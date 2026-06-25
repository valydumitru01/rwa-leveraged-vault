# Running `make` without a target should prepare the complete local environment.
.DEFAULT_GOAL := dev

# These targets describe actions rather than files, so Make must always run them.
.PHONY: dev check-tools cluster images worker-image api-image frontend-image deploy \
	postgres-forward postgres-forward-stop api-forward api-forward-stop \
	frontend-forward frontend-forward-stop status worker-logs api-logs frontend-logs

# Keep names used by Docker, kind, and Kubernetes in one place so the commands
# below cannot silently drift apart.
WORKER_IMAGE := rwa-worker:local
API_IMAGE := rwa-api:local
FRONTEND_IMAGE := rwa-frontend:local
KIND_CLUSTER := rwa
KUBE_CONTEXT := kind-$(KIND_CLUSTER)
K8S_NAMESPACE := rwa
WORKER_DEPLOYMENT := rwa-worker
API_DEPLOYMENT := rwa-api
FRONTEND_DEPLOYMENT := rwa-frontend

# Developers may override the host port with `POSTGRES_LOCAL_PORT=5433 make`.
# The PID and log files let the tunnel survive after Make exits while still
# giving us a reliable way to detect, diagnose, and stop the process later.
POSTGRES_LOCAL_PORT ?= 5432
POSTGRES_FORWARD_PID := /tmp/leveraged-vault-postgres-forward.pid
POSTGRES_FORWARD_LOG := /tmp/leveraged-vault-postgres-forward.log
API_LOCAL_PORT ?= 3000
API_FORWARD_PID := /tmp/leveraged-vault-api-forward.pid
API_FORWARD_LOG := /tmp/leveraged-vault-api-forward.log
FRONTEND_LOCAL_PORT ?= 4200
FRONTEND_FORWARD_PID := /tmp/leveraged-vault-frontend-forward.pid
FRONTEND_FORWARD_LOG := /tmp/leveraged-vault-frontend-forward.log

# The default development workflow. Running plain `make` executes these steps
# in order, even when the caller has enabled parallel Make execution.
dev:
	@$(MAKE) check-tools
	@$(MAKE) cluster
	@$(MAKE) images
	@$(MAKE) deploy
	@$(MAKE) postgres-forward
	@$(MAKE) api-forward
	@$(MAKE) frontend-forward
	@$(MAKE) status
	@echo
	@echo "Development environment is ready."
	@echo "PostgreSQL: localhost:$(POSTGRES_LOCAL_PORT)"
	@echo "Database: rwa_platform  User: rwa"
	@echo "API: http://localhost:$(API_LOCAL_PORT)"
	@echo "Dashboard: http://localhost:$(FRONTEND_LOCAL_PORT)"

# Fail early with a useful message instead of failing halfway through a deploy.
check-tools:
	@for tool in docker kind kubectl; do \
		command -v $$tool >/dev/null || { echo "Missing required tool: $$tool"; exit 1; }; \
	done
	@docker info >/dev/null 2>&1 || { \
		echo "Docker is not running. Start Docker Desktop and run make again."; \
		exit 1; \
	}

# Reuse the local cluster when it exists so database state and pulled images are
# preserved. Explicitly selecting the context avoids changing the user's active
# kubectl context or accidentally deploying to another cluster.
cluster:
	@if ! kind get clusters 2>/dev/null | grep -qx "$(KIND_CLUSTER)"; then \
		echo "Creating kind cluster $(KIND_CLUSTER)..."; \
		kind create cluster --name $(KIND_CLUSTER); \
	else \
		echo "kind cluster $(KIND_CLUSTER) already exists."; \
	fi
	@kubectl --context $(KUBE_CONTEXT) cluster-info >/dev/null

# Build all local application images before applying their Kubernetes objects.
images:
	@$(MAKE) worker-image
	@$(MAKE) api-image
	@$(MAKE) frontend-image

# A kind cluster cannot directly see images stored by Docker Desktop. Build each
# application locally, then copy its image into kind's container runtime.
worker-image:
	docker build -t $(WORKER_IMAGE) worker
	kind load docker-image $(WORKER_IMAGE) --name $(KIND_CLUSTER)

api-image:
	docker build -t $(API_IMAGE) api
	kind load docker-image $(API_IMAGE) --name $(KIND_CLUSTER)

frontend-image:
	docker build -t $(FRONTEND_IMAGE) frontend
	kind load docker-image $(FRONTEND_IMAGE) --name $(KIND_CLUSTER)

# Apply the desired Kubernetes state, then restart the worker because its local
# image tags do not change between builds. Waiting for every workload makes a
# successful `make` mean that the whole environment is actually ready.
deploy:
	kubectl --context $(KUBE_CONTEXT) apply -k .
	kubectl --context $(KUBE_CONTEXT) rollout restart \
		deployment/$(WORKER_DEPLOYMENT) -n $(K8S_NAMESPACE)
	kubectl --context $(KUBE_CONTEXT) rollout restart \
		deployment/$(API_DEPLOYMENT) -n $(K8S_NAMESPACE)
	kubectl --context $(KUBE_CONTEXT) rollout restart \
		deployment/$(FRONTEND_DEPLOYMENT) -n $(K8S_NAMESPACE)
	kubectl --context $(KUBE_CONTEXT) rollout status \
		deployment/anvil -n $(K8S_NAMESPACE) --timeout=120s
	kubectl --context $(KUBE_CONTEXT) rollout status \
		statefulset/postgres -n $(K8S_NAMESPACE) --timeout=120s
	kubectl --context $(KUBE_CONTEXT) rollout status \
		deployment/$(API_DEPLOYMENT) -n $(K8S_NAMESPACE) --timeout=120s
	kubectl --context $(KUBE_CONTEXT) rollout status \
		deployment/$(FRONTEND_DEPLOYMENT) -n $(K8S_NAMESPACE) --timeout=120s
	kubectl --context $(KUBE_CONTEXT) rollout status \
		deployment/$(WORKER_DEPLOYMENT) -n $(K8S_NAMESPACE) --timeout=120s

# Expose the cluster-only Postgres Service to tools running on the Mac. Reuse a
# tunnel started by an earlier Make run, but reject an unrelated process on the
# same port rather than killing or replacing something the user owns.
postgres-forward:
	@if [ -f "$(POSTGRES_FORWARD_PID)" ] && \
		kill -0 "$$(cat "$(POSTGRES_FORWARD_PID)")" 2>/dev/null; then \
		echo "PostgreSQL port-forward is already running on localhost:$(POSTGRES_LOCAL_PORT)."; \
	elif lsof -nP -iTCP:$(POSTGRES_LOCAL_PORT) -sTCP:LISTEN >/dev/null 2>&1; then \
		listener_pid="$$(lsof -tiTCP:$(POSTGRES_LOCAL_PORT) -sTCP:LISTEN | head -n 1)"; \
		listener_command="$$(ps -p "$$listener_pid" -o command=)"; \
		if echo "$$listener_command" | grep -q "kubectl.*port-forward.*service/postgres"; then \
			echo "$$listener_pid" >"$(POSTGRES_FORWARD_PID)"; \
			echo "An existing PostgreSQL port-forward is already using localhost:$(POSTGRES_LOCAL_PORT)."; \
		else \
			echo "Port $(POSTGRES_LOCAL_PORT) is already used by another process:"; \
			echo "$$listener_command"; \
			echo "Use another port, for example: POSTGRES_LOCAL_PORT=5433 make"; \
			exit 1; \
		fi; \
	else \
		rm -f "$(POSTGRES_FORWARD_PID)"; \
		echo "Starting PostgreSQL port-forward on localhost:$(POSTGRES_LOCAL_PORT)..."; \
		nohup kubectl --context $(KUBE_CONTEXT) port-forward \
			-n $(K8S_NAMESPACE) service/postgres \
			$(POSTGRES_LOCAL_PORT):5432 \
			>"$(POSTGRES_FORWARD_LOG)" 2>&1 & \
		echo $$! >"$(POSTGRES_FORWARD_PID)"; \
		sleep 2; \
		if ! kill -0 "$$(cat "$(POSTGRES_FORWARD_PID)")" 2>/dev/null; then \
			echo "Port-forward failed. See $(POSTGRES_FORWARD_LOG)"; \
			exit 1; \
		fi \
	fi

# Stop only the background tunnel recorded by this project.
postgres-forward-stop:
	@if [ -f "$(POSTGRES_FORWARD_PID)" ] && \
		kill -0 "$$(cat "$(POSTGRES_FORWARD_PID)")" 2>/dev/null; then \
		kill "$$(cat "$(POSTGRES_FORWARD_PID)")"; \
		echo "PostgreSQL port-forward stopped."; \
	else \
		echo "PostgreSQL port-forward is not running."; \
	fi
	@rm -f "$(POSTGRES_FORWARD_PID)"

# Make the cluster-only HTTP Service available to curl, browsers, and frontend
# code on the Mac. This mirrors the Postgres tunnel and is safe to run repeatedly.
api-forward:
	@if [ -f "$(API_FORWARD_PID)" ] && \
		kill -0 "$$(cat "$(API_FORWARD_PID)")" 2>/dev/null; then \
		echo "API port-forward is already running on http://localhost:$(API_LOCAL_PORT)."; \
	elif lsof -nP -iTCP:$(API_LOCAL_PORT) -sTCP:LISTEN >/dev/null 2>&1; then \
		listener_pid="$$(lsof -tiTCP:$(API_LOCAL_PORT) -sTCP:LISTEN | head -n 1)"; \
		listener_command="$$(ps -p "$$listener_pid" -o command=)"; \
		if echo "$$listener_command" | grep -q "kubectl.*port-forward.*service/rwa-api"; then \
			echo "$$listener_pid" >"$(API_FORWARD_PID)"; \
			echo "An existing API port-forward is already using http://localhost:$(API_LOCAL_PORT)."; \
		else \
			echo "Port $(API_LOCAL_PORT) is already used by another process:"; \
			echo "$$listener_command"; \
			echo "Use another port, for example: API_LOCAL_PORT=3001 make"; \
			exit 1; \
		fi; \
	else \
		rm -f "$(API_FORWARD_PID)"; \
		echo "Starting API port-forward on http://localhost:$(API_LOCAL_PORT)..."; \
		nohup kubectl --context $(KUBE_CONTEXT) port-forward \
			-n $(K8S_NAMESPACE) service/rwa-api \
			$(API_LOCAL_PORT):3000 \
			>"$(API_FORWARD_LOG)" 2>&1 & \
		echo $$! >"$(API_FORWARD_PID)"; \
		sleep 2; \
		if ! kill -0 "$$(cat "$(API_FORWARD_PID)")" 2>/dev/null; then \
			echo "API port-forward failed. See $(API_FORWARD_LOG)"; \
			exit 1; \
		fi \
	fi

api-forward-stop:
	@if [ -f "$(API_FORWARD_PID)" ] && \
		kill -0 "$$(cat "$(API_FORWARD_PID)")" 2>/dev/null; then \
		kill "$$(cat "$(API_FORWARD_PID)")"; \
		echo "API port-forward stopped."; \
	else \
		echo "API port-forward is not running."; \
	fi
	@rm -f "$(API_FORWARD_PID)"

# Expose the nginx dashboard to the Mac. nginx proxies /api to the API Service
# inside Kubernetes, so the browser uses one origin and needs no CORS exceptions.
frontend-forward:
	@if [ -f "$(FRONTEND_FORWARD_PID)" ] && \
		kill -0 "$$(cat "$(FRONTEND_FORWARD_PID)")" 2>/dev/null; then \
		echo "Frontend port-forward is already running on http://localhost:$(FRONTEND_LOCAL_PORT)."; \
	elif lsof -nP -iTCP:$(FRONTEND_LOCAL_PORT) -sTCP:LISTEN >/dev/null 2>&1; then \
		listener_pid="$$(lsof -tiTCP:$(FRONTEND_LOCAL_PORT) -sTCP:LISTEN | head -n 1)"; \
		listener_command="$$(ps -p "$$listener_pid" -o command=)"; \
		if echo "$$listener_command" | grep -q "kubectl.*port-forward.*service/rwa-frontend"; then \
			echo "$$listener_pid" >"$(FRONTEND_FORWARD_PID)"; \
			echo "An existing frontend port-forward is already using http://localhost:$(FRONTEND_LOCAL_PORT)."; \
		else \
			echo "Port $(FRONTEND_LOCAL_PORT) is already used by another process:"; \
			echo "$$listener_command"; \
			echo "Use another port, for example: FRONTEND_LOCAL_PORT=4201 make"; \
			exit 1; \
		fi; \
	else \
		rm -f "$(FRONTEND_FORWARD_PID)"; \
		echo "Starting frontend port-forward on http://localhost:$(FRONTEND_LOCAL_PORT)..."; \
		nohup kubectl --context $(KUBE_CONTEXT) port-forward \
			-n $(K8S_NAMESPACE) service/rwa-frontend \
			$(FRONTEND_LOCAL_PORT):80 \
			>"$(FRONTEND_FORWARD_LOG)" 2>&1 & \
		echo $$! >"$(FRONTEND_FORWARD_PID)"; \
		sleep 2; \
		if ! kill -0 "$$(cat "$(FRONTEND_FORWARD_PID)")" 2>/dev/null; then \
			echo "Frontend port-forward failed. See $(FRONTEND_FORWARD_LOG)"; \
			exit 1; \
		fi \
	fi

frontend-forward-stop:
	@if [ -f "$(FRONTEND_FORWARD_PID)" ] && \
		kill -0 "$$(cat "$(FRONTEND_FORWARD_PID)")" 2>/dev/null; then \
		kill "$$(cat "$(FRONTEND_FORWARD_PID)")"; \
		echo "Frontend port-forward stopped."; \
	else \
		echo "Frontend port-forward is not running."; \
	fi
	@rm -f "$(FRONTEND_FORWARD_PID)"

# Give a compact view of whether each application Pod is ready.
status:
	kubectl --context $(KUBE_CONTEXT) get pods -n $(K8S_NAMESPACE)

# Follow the current worker Pod through its stable Deployment name, avoiding the
# need to copy a generated Pod name after every rollout.
worker-logs:
	kubectl --context $(KUBE_CONTEXT) logs \
		-n $(K8S_NAMESPACE) deployment/$(WORKER_DEPLOYMENT) --follow

api-logs:
	kubectl --context $(KUBE_CONTEXT) logs \
		-n $(K8S_NAMESPACE) deployment/$(API_DEPLOYMENT) --follow

frontend-logs:
	kubectl --context $(KUBE_CONTEXT) logs \
		-n $(K8S_NAMESPACE) deployment/$(FRONTEND_DEPLOYMENT) --follow
