mod application;
mod domain;
mod postgres;

use std::{env, error::Error, time::Duration};

use application::Worker;
use postgres::PostgresWorkflowStore;
use tokio::time::sleep;
use tokio_postgres::NoTls;

const POLL_INTERVAL: Duration = Duration::from_secs(1);
const RECONNECT_DELAY: Duration = Duration::from_secs(3);

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error>> {
    let database_url =
        env::var("DATABASE_URL").expect("DATABASE_URL environment variable must be set");
    let worker_id =
        env::var("HOSTNAME").unwrap_or_else(|_| format!("rwa-worker-{}", std::process::id()));

    loop {
        if let Err(error) = run_session(&database_url, &worker_id).await {
            eprintln!("worker session stopped: {error}; reconnecting...");
            sleep(RECONNECT_DELAY).await;
        }
    }
}

async fn run_session(database_url: &str, worker_id: &str) -> Result<(), Box<dyn Error>> {
    let (client, connection) = tokio_postgres::connect(database_url, NoTls).await?;

    tokio::spawn(async move {
        if let Err(error) = connection.await {
            eprintln!("database connection error: {error}");
        }
    });

    println!("worker {worker_id} connected to PostgreSQL");

    let store = PostgresWorkflowStore::new(client);
    Worker::new(store, worker_id.to_owned(), POLL_INTERVAL)
        .run()
        .await?;

    Ok(())
}
