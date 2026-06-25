# RWA Vault Dashboard

Angular dashboard for the local leveraged RWA workflow.

The production image uses nginx to serve Angular and proxy `/api` to the
`rwa-api` Kubernetes Service. This keeps frontend and API requests on the same
browser origin.

Run the entire environment from the repository root:

```bash
make
```

Then open:

```text
http://localhost:4200
```

The dashboard can:

- create a local test identity;
- open a mock private-credit position;
- calculate target exposure and expected debt;
- display position state and audit events;
- poll for workflow updates;
- request a position unwind;
- restore the selected identity and position after refresh.

For Angular development outside Kubernetes, keep the API available on port
`3000` and run:

```bash
npm start
```

The development proxy forwards `/api` to `http://localhost:3000`.
