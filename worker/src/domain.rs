use std::fmt;

#[derive(Debug, Clone)]
pub struct WorkflowJob {
    pub id: String,
    pub position_id: String,
    pub job_type: JobType,
    pub attempts: i32,
    pub max_attempts: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JobType {
    OpenPosition,
    ClosePosition,
}

impl JobType {
    pub fn parse(value: &str) -> Result<Self, DomainError> {
        match value {
            "OPEN_POSITION" => Ok(Self::OpenPosition),
            "CLOSE_POSITION" => Ok(Self::ClosePosition),
            other => Err(DomainError::UnknownJobType(other.to_owned())),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::OpenPosition => "OPEN_POSITION",
            Self::ClosePosition => "CLOSE_POSITION",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PositionStatus {
    Requested,
    ReservingFunds,
    BridgeFunded,
    SubscriptionPending,
    AwaitingEpoch,
    TokensClaimed,
    CollateralDeposited,
    StablecoinBorrowed,
    BridgeRepaid,
    Active,
    Failed,
    ManualReview,
    Unwinding,
    Closed,
}

impl PositionStatus {
    pub fn parse(value: &str) -> Result<Self, DomainError> {
        match value {
            "REQUESTED" => Ok(Self::Requested),
            "RESERVING_FUNDS" => Ok(Self::ReservingFunds),
            "BRIDGE_FUNDED" => Ok(Self::BridgeFunded),
            "SUBSCRIPTION_PENDING" => Ok(Self::SubscriptionPending),
            "AWAITING_EPOCH" => Ok(Self::AwaitingEpoch),
            "TOKENS_CLAIMED" => Ok(Self::TokensClaimed),
            "COLLATERAL_DEPOSITED" => Ok(Self::CollateralDeposited),
            "STABLECOIN_BORROWED" => Ok(Self::StablecoinBorrowed),
            "BRIDGE_REPAID" => Ok(Self::BridgeRepaid),
            "ACTIVE" => Ok(Self::Active),
            "FAILED" => Ok(Self::Failed),
            "MANUAL_REVIEW" => Ok(Self::ManualReview),
            "UNWINDING" => Ok(Self::Unwinding),
            "CLOSED" => Ok(Self::Closed),
            other => Err(DomainError::UnknownPositionStatus(other.to_owned())),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Requested => "REQUESTED",
            Self::ReservingFunds => "RESERVING_FUNDS",
            Self::BridgeFunded => "BRIDGE_FUNDED",
            Self::SubscriptionPending => "SUBSCRIPTION_PENDING",
            Self::AwaitingEpoch => "AWAITING_EPOCH",
            Self::TokensClaimed => "TOKENS_CLAIMED",
            Self::CollateralDeposited => "COLLATERAL_DEPOSITED",
            Self::StablecoinBorrowed => "STABLECOIN_BORROWED",
            Self::BridgeRepaid => "BRIDGE_REPAID",
            Self::Active => "ACTIVE",
            Self::Failed => "FAILED",
            Self::ManualReview => "MANUAL_REVIEW",
            Self::Unwinding => "UNWINDING",
            Self::Closed => "CLOSED",
        }
    }

    pub fn event_type(self) -> &'static str {
        match self {
            Self::Requested => "POSITION_REQUESTED",
            Self::ReservingFunds => "FUNDS_RESERVING",
            Self::BridgeFunded => "BRIDGE_FUNDED",
            Self::SubscriptionPending => "RWA_SUBSCRIPTION_PENDING",
            Self::AwaitingEpoch => "RWA_AWAITING_EPOCH",
            Self::TokensClaimed => "RWA_TOKENS_CLAIMED",
            Self::CollateralDeposited => "RWA_COLLATERAL_DEPOSITED",
            Self::StablecoinBorrowed => "STABLECOIN_BORROWED",
            Self::BridgeRepaid => "BRIDGE_REPAID",
            Self::Active => "POSITION_ACTIVE",
            Self::Failed => "POSITION_FAILED",
            Self::ManualReview => "POSITION_MANUAL_REVIEW",
            Self::Unwinding => "POSITION_UNWINDING",
            Self::Closed => "POSITION_CLOSED",
        }
    }

    fn next_open_status(self) -> Option<Self> {
        match self {
            Self::Requested => Some(Self::ReservingFunds),
            Self::ReservingFunds => Some(Self::BridgeFunded),
            Self::BridgeFunded => Some(Self::SubscriptionPending),
            Self::SubscriptionPending => Some(Self::AwaitingEpoch),
            Self::AwaitingEpoch => Some(Self::TokensClaimed),
            Self::TokensClaimed => Some(Self::CollateralDeposited),
            Self::CollateralDeposited => Some(Self::StablecoinBorrowed),
            Self::StablecoinBorrowed => Some(Self::BridgeRepaid),
            Self::BridgeRepaid => Some(Self::Active),
            Self::Active | Self::Failed | Self::ManualReview | Self::Unwinding | Self::Closed => {
                None
            }
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct PositionContext {
    pub status: PositionStatus,
    pub close_requested: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TransitionPlan {
    pub next_status: Option<PositionStatus>,
    pub follow_up_job: Option<JobType>,
}

impl TransitionPlan {
    fn complete_without_change() -> Self {
        Self {
            next_status: None,
            follow_up_job: None,
        }
    }
}

/// Decide the next durable state without performing I/O.
///
/// Keeping this pure makes the financial workflow easy to test and ensures
/// PostgreSQL, Ethereum, or retry mechanics cannot silently redefine it.
pub fn plan_transition(job_type: JobType, position: PositionContext) -> TransitionPlan {
    match job_type {
        JobType::OpenPosition => plan_open(position),
        JobType::ClosePosition => plan_close(position),
    }
}

fn plan_open(position: PositionContext) -> TransitionPlan {
    if position.close_requested {
        return TransitionPlan::complete_without_change();
    }

    let Some(next_status) = position.status.next_open_status() else {
        return TransitionPlan::complete_without_change();
    };

    TransitionPlan {
        next_status: Some(next_status),
        follow_up_job: (next_status != PositionStatus::Active).then_some(JobType::OpenPosition),
    }
}

fn plan_close(position: PositionContext) -> TransitionPlan {
    match position.status {
        PositionStatus::Closed => TransitionPlan::complete_without_change(),
        PositionStatus::Unwinding => TransitionPlan {
            next_status: Some(PositionStatus::Closed),
            follow_up_job: None,
        },
        _ => TransitionPlan {
            next_status: Some(PositionStatus::Unwinding),
            follow_up_job: Some(JobType::ClosePosition),
        },
    }
}

#[derive(Debug)]
pub enum DomainError {
    UnknownJobType(String),
    UnknownPositionStatus(String),
}

impl fmt::Display for DomainError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownJobType(value) => write!(formatter, "unknown job type: {value}"),
            Self::UnknownPositionStatus(value) => {
                write!(formatter, "unknown position status: {value}")
            }
        }
    }
}

impl std::error::Error for DomainError {}

#[cfg(test)]
mod tests {
    use super::{JobType, PositionContext, PositionStatus, TransitionPlan, plan_transition};

    #[test]
    fn open_workflow_reaches_active_in_order() {
        let expected = [
            PositionStatus::ReservingFunds,
            PositionStatus::BridgeFunded,
            PositionStatus::SubscriptionPending,
            PositionStatus::AwaitingEpoch,
            PositionStatus::TokensClaimed,
            PositionStatus::CollateralDeposited,
            PositionStatus::StablecoinBorrowed,
            PositionStatus::BridgeRepaid,
            PositionStatus::Active,
        ];
        let mut status = PositionStatus::Requested;

        for expected_status in expected {
            let plan = plan_transition(
                JobType::OpenPosition,
                PositionContext {
                    status,
                    close_requested: false,
                },
            );
            assert_eq!(plan.next_status, Some(expected_status));
            status = expected_status;
        }

        assert_eq!(
            plan_transition(
                JobType::OpenPosition,
                PositionContext {
                    status,
                    close_requested: false,
                },
            ),
            TransitionPlan::complete_without_change()
        );
    }

    #[test]
    fn close_request_interrupts_opening() {
        assert_eq!(
            plan_transition(
                JobType::OpenPosition,
                PositionContext {
                    status: PositionStatus::SubscriptionPending,
                    close_requested: true,
                },
            ),
            TransitionPlan::complete_without_change()
        );
    }

    #[test]
    fn close_workflow_unwinds_then_closes() {
        assert_eq!(
            plan_transition(
                JobType::ClosePosition,
                PositionContext {
                    status: PositionStatus::Active,
                    close_requested: true,
                },
            ),
            TransitionPlan {
                next_status: Some(PositionStatus::Unwinding),
                follow_up_job: Some(JobType::ClosePosition),
            }
        );
        assert_eq!(
            plan_transition(
                JobType::ClosePosition,
                PositionContext {
                    status: PositionStatus::Unwinding,
                    close_requested: true,
                },
            ),
            TransitionPlan {
                next_status: Some(PositionStatus::Closed),
                follow_up_job: None,
            }
        );
    }
}
