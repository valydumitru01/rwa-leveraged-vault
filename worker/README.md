# RWA Workflow Worker

The Rust worker uses a lightweight hexagonal architecture:

```text
main.rs
  └── application::Worker
        ├── WorkflowStore port
        │     └── postgres::PostgresWorkflowStore
        └── domain::plan_transition
```

## Responsibilities

- `domain.rs`
  - workflow job and position-state types;
  - pure open/close transition rules;
  - no database, Tokio, Kubernetes, or Ethereum dependencies.

- `application.rs`
  - polling and job-processing loop;
  - logging and failure orchestration;
  - depends only on the `WorkflowStore` port.

- `postgres.rs`
  - PostgreSQL implementation of `WorkflowStore`;
  - job claiming with `FOR UPDATE SKIP LOCKED`;
  - stale-lock recovery, retries, and atomic state/event/job updates.

- `main.rs`
  - process configuration;
  - database connection and reconnection;
  - concrete dependency wiring.

The current transitions are mocked. They produce durable workflow behavior for
the dashboard but do not yet submit Ethereum transactions:

```text
REQUESTED
→ RESERVING_FUNDS
→ BRIDGE_FUNDED
→ SUBSCRIPTION_PENDING
→ AWAITING_EPOCH
→ TOKENS_CLAIMED
→ COLLATERAL_DEPOSITED
→ STABLECOIN_BORROWED
→ BRIDGE_REPAID
→ ACTIVE
```

A close request takes priority over unfinished opening work:

```text
any non-closed state → UNWINDING → CLOSED
```
