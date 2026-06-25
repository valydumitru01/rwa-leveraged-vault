use std::time::Duration;

use async_trait::async_trait;
use tokio::time::sleep;

use crate::domain::{PositionStatus, WorkflowJob};

#[derive(Debug)]
pub struct ExecutionReport {
    pub previous_status: PositionStatus,
    pub next_status: Option<PositionStatus>,
}

#[async_trait]
pub trait WorkflowStore {
    type Error: std::error::Error + Send + Sync + 'static;

    async fn claim_next(&mut self, worker_id: &str) -> Result<Option<WorkflowJob>, Self::Error>;

    async fn execute_claimed(
        &mut self,
        worker_id: &str,
        job: &WorkflowJob,
    ) -> Result<ExecutionReport, Self::Error>;

    async fn record_failure(
        &mut self,
        worker_id: &str,
        job: &WorkflowJob,
        error_message: &str,
    ) -> Result<(), Self::Error>;
}

pub struct Worker<S> {
    store: S,
    worker_id: String,
    poll_interval: Duration,
}

impl<S> Worker<S>
where
    S: WorkflowStore,
{
    pub fn new(store: S, worker_id: String, poll_interval: Duration) -> Self {
        Self {
            store,
            worker_id,
            poll_interval,
        }
    }

    pub async fn run(mut self) -> Result<(), S::Error> {
        loop {
            let Some(job) = self.store.claim_next(&self.worker_id).await? else {
                sleep(self.poll_interval).await;
                continue;
            };

            println!(
                "claimed job {} type={} position={} attempt={}/{}",
                job.id,
                job.job_type.as_str(),
                job.position_id,
                job.attempts,
                job.max_attempts
            );

            match self.store.execute_claimed(&self.worker_id, &job).await {
                Ok(report) => {
                    if let Some(next_status) = report.next_status {
                        println!(
                            "position {} advanced {} -> {}",
                            job.position_id,
                            report.previous_status.as_str(),
                            next_status.as_str()
                        );
                    } else {
                        println!(
                            "job {} completed without changing position {}",
                            job.id, job.position_id
                        );
                    }
                }
                Err(error) => {
                    eprintln!("job {} failed: {error}", job.id);
                    self.store
                        .record_failure(&self.worker_id, &job, &error.to_string())
                        .await?;
                }
            }
        }
    }
}
