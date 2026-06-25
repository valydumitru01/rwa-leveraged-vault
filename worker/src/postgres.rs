use std::fmt;

use async_trait::async_trait;
use tokio_postgres::{Client, Row};

use crate::{
    application::{ExecutionReport, WorkflowStore},
    domain::{DomainError, JobType, PositionContext, PositionStatus, WorkflowJob, plan_transition},
};

const STEP_DELAY_SECONDS: i32 = 2;
const STALE_LOCK_SECONDS: i32 = 30;

pub struct PostgresWorkflowStore {
    client: Client,
}

impl PostgresWorkflowStore {
    pub fn new(client: Client) -> Self {
        Self { client }
    }
}

#[async_trait]
impl WorkflowStore for PostgresWorkflowStore {
    type Error = PostgresStoreError;

    async fn claim_next(&mut self, worker_id: &str) -> Result<Option<WorkflowJob>, Self::Error> {
        let transaction = self.client.transaction().await?;
        let row = transaction
            .query_opt(
                "
                WITH candidate AS (
                    SELECT id
                    FROM workflow_jobs
                    WHERE (
                        status = 'PENDING'
                        AND available_at <= now()
                    ) OR (
                        status = 'PROCESSING'
                        AND locked_at < now() - ($2::int * interval '1 second')
                        AND attempts < max_attempts
                    )
                    ORDER BY available_at ASC, created_at ASC
                    FOR UPDATE SKIP LOCKED
                    LIMIT 1
                )
                UPDATE workflow_jobs AS job
                SET status = 'PROCESSING',
                    attempts = attempts + 1,
                    locked_by = $1,
                    locked_at = now(),
                    updated_at = now(),
                    last_error = NULL
                FROM candidate
                WHERE job.id = candidate.id
                RETURNING
                    job.id::text,
                    job.position_id::text,
                    job.job_type,
                    job.attempts,
                    job.max_attempts
                ",
                &[&worker_id, &STALE_LOCK_SECONDS],
            )
            .await?;
        transaction.commit().await?;

        row.map(job_from_row).transpose()
    }

    async fn execute_claimed(
        &mut self,
        worker_id: &str,
        job: &WorkflowJob,
    ) -> Result<ExecutionReport, Self::Error> {
        let transaction = self.client.transaction().await?;

        let claimed = transaction
            .query_opt(
                "
                SELECT 1
                FROM workflow_jobs
                WHERE id = $1::text::uuid
                  AND status = 'PROCESSING'
                  AND locked_by = $2
                FOR UPDATE
                ",
                &[&job.id, &worker_id],
            )
            .await?;

        if claimed.is_none() {
            return Err(PostgresStoreError::LostJobClaim(job.id.clone()));
        }

        let row = transaction
            .query_opt(
                "
                SELECT status::text, close_requested
                FROM positions
                WHERE id = $1::text::uuid
                FOR UPDATE
                ",
                &[&job.position_id],
            )
            .await?
            .ok_or_else(|| PostgresStoreError::MissingPosition(job.position_id.clone()))?;

        let current_status = PositionStatus::parse(row.get("status"))?;
        let context = PositionContext {
            status: current_status,
            close_requested: row.get("close_requested"),
        };
        let plan = plan_transition(job.job_type, context);

        if let Some(next_status) = plan.next_status {
            update_position_status(&transaction, &job.position_id, next_status).await?;
            append_status_event(
                &transaction,
                &job.position_id,
                next_status,
                worker_id,
                current_status,
            )
            .await?;
        }

        complete_job(&transaction, &job.id).await?;

        if let Some(follow_up_job) = plan.follow_up_job {
            enqueue_job(
                &transaction,
                &job.position_id,
                follow_up_job,
                STEP_DELAY_SECONDS,
            )
            .await?;
        }

        transaction.commit().await?;

        Ok(ExecutionReport {
            previous_status: current_status,
            next_status: plan.next_status,
        })
    }

    async fn record_failure(
        &mut self,
        worker_id: &str,
        job: &WorkflowJob,
        error_message: &str,
    ) -> Result<(), Self::Error> {
        let transaction = self.client.transaction().await?;
        let terminal = job.attempts >= job.max_attempts;

        transaction
            .execute(
                "
                UPDATE workflow_jobs
                SET status = CASE
                        WHEN $4 THEN 'FAILED'::workflow_job_status
                        ELSE 'PENDING'::workflow_job_status
                    END,
                    available_at = CASE
                        WHEN $4 THEN available_at
                        ELSE now() + make_interval(secs => LEAST(30, attempts * 2))
                    END,
                    locked_by = NULL,
                    locked_at = NULL,
                    last_error = $3,
                    updated_at = now()
                WHERE id = $1::text::uuid
                  AND locked_by = $2
                ",
                &[&job.id, &worker_id, &error_message, &terminal],
            )
            .await?;

        if terminal {
            mark_position_failed(&transaction, job, worker_id, error_message).await?;
        }

        transaction.commit().await?;
        Ok(())
    }
}

fn job_from_row(row: Row) -> Result<WorkflowJob, PostgresStoreError> {
    let job_type: String = row.get("job_type");

    Ok(WorkflowJob {
        id: row.get("id"),
        position_id: row.get("position_id"),
        job_type: JobType::parse(&job_type)?,
        attempts: row.get("attempts"),
        max_attempts: row.get("max_attempts"),
    })
}

async fn update_position_status(
    transaction: &tokio_postgres::Transaction<'_>,
    position_id: &str,
    status: PositionStatus,
) -> Result<(), PostgresStoreError> {
    transaction
        .execute(
            "
            UPDATE positions
            SET status = $2::text::position_status,
                version = version + 1,
                updated_at = now()
            WHERE id = $1::text::uuid
            ",
            &[&position_id, &status.as_str()],
        )
        .await?;
    Ok(())
}

async fn append_status_event(
    transaction: &tokio_postgres::Transaction<'_>,
    position_id: &str,
    status: PositionStatus,
    worker_id: &str,
    previous_status: PositionStatus,
) -> Result<(), PostgresStoreError> {
    transaction
        .execute(
            "
            INSERT INTO audit_events (
                position_id,
                event_type,
                actor_type,
                actor_id,
                payload
            )
            VALUES (
                $1::text::uuid,
                $2,
                'WORKER',
                $3,
                jsonb_build_object(
                    'previousStatus', $4::text,
                    'status', $5::text,
                    'mocked', true
                )
            )
            ",
            &[
                &position_id,
                &status.event_type(),
                &worker_id,
                &previous_status.as_str(),
                &status.as_str(),
            ],
        )
        .await?;
    Ok(())
}

async fn enqueue_job(
    transaction: &tokio_postgres::Transaction<'_>,
    position_id: &str,
    job_type: JobType,
    delay_seconds: i32,
) -> Result<(), PostgresStoreError> {
    transaction
        .execute(
            "
            INSERT INTO workflow_jobs (
                position_id,
                job_type,
                available_at
            )
            VALUES (
                $1::text::uuid,
                $2,
                now() + ($3::int * interval '1 second')
            )
            ",
            &[&position_id, &job_type.as_str(), &delay_seconds],
        )
        .await?;
    Ok(())
}

async fn complete_job(
    transaction: &tokio_postgres::Transaction<'_>,
    job_id: &str,
) -> Result<(), PostgresStoreError> {
    transaction
        .execute(
            "
            UPDATE workflow_jobs
            SET status = 'COMPLETED',
                locked_by = NULL,
                locked_at = NULL,
                updated_at = now()
            WHERE id = $1::text::uuid
            ",
            &[&job_id],
        )
        .await?;
    Ok(())
}

async fn mark_position_failed(
    transaction: &tokio_postgres::Transaction<'_>,
    job: &WorkflowJob,
    worker_id: &str,
    error_message: &str,
) -> Result<(), PostgresStoreError> {
    transaction
        .execute(
            "
            UPDATE positions
            SET status = 'FAILED',
                version = version + 1,
                updated_at = now()
            WHERE id = $1::text::uuid
              AND status NOT IN ('CLOSED', 'UNWINDING')
            ",
            &[&job.position_id],
        )
        .await?;

    transaction
        .execute(
            "
            INSERT INTO audit_events (
                position_id,
                event_type,
                actor_type,
                actor_id,
                payload
            )
            VALUES (
                $1::text::uuid,
                'WORKFLOW_FAILED',
                'WORKER',
                $2,
                jsonb_build_object(
                    'jobId', $3::text,
                    'jobType', $4::text,
                    'error', $5::text
                )
            )
            ",
            &[
                &job.position_id,
                &worker_id,
                &job.id,
                &job.job_type.as_str(),
                &error_message,
            ],
        )
        .await?;
    Ok(())
}

#[derive(Debug)]
pub enum PostgresStoreError {
    Database(tokio_postgres::Error),
    Domain(DomainError),
    MissingPosition(String),
    LostJobClaim(String),
}

impl fmt::Display for PostgresStoreError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Database(error) => write!(formatter, "database error: {error}"),
            Self::Domain(error) => write!(formatter, "domain error: {error}"),
            Self::MissingPosition(id) => write!(formatter, "position {id} does not exist"),
            Self::LostJobClaim(id) => write!(formatter, "job {id} is no longer claimed"),
        }
    }
}

impl std::error::Error for PostgresStoreError {}

impl From<tokio_postgres::Error> for PostgresStoreError {
    fn from(error: tokio_postgres::Error) -> Self {
        Self::Database(error)
    }
}

impl From<DomainError> for PostgresStoreError {
    fn from(error: DomainError) -> Self {
        Self::Domain(error)
    }
}
