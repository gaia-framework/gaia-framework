# Local Kubernetes Setup for Gaia Framework

This folder contains Kubernetes manifests for **local development and testing only** using Docker Desktop's Kubernetes.

## Prerequisites

- Docker Desktop with Kubernetes enabled
- `kubectl` installed

## Setup Steps

### 1. Create Kubernetes Secrets

Create a secret for the backend environment variables:
```sh
kubectl create secret generic gaia-backend-env --from-env-file=apps/backend/.env
```

Create a secret for Postgres credentials:
```sh
kubectl create secret generic postgres-secret \
  --from-literal=POSTGRES_USER=postgres \
  --from-literal=POSTGRES_PASSWORD=postgres \
  --from-literal=POSTGRES_DB=gaia
```

**Note:** Verify the `POSTGRES_DATABSE_URL` environment variable points to the kubernetes service name, instead of `localhost`

### 2. Deploy Persistent Volume for Postgres

```sh
kubectl apply -f local/postgres-pv.yaml
```

### 3. Deploy Postgres Database

```sh
kubectl apply -f local/postgres-deployment.yaml
```

### 4. Build the Backend Docker Image

Build the backend image locally (from the project root):
```sh
docker build -t gaiaframework-backend:latest -f ./apps/backend/Dockerfile .
```

### 5. Deploy Backend Service

```sh
kubectl apply -f local/backend-deployment.local.yaml
```

### 6. Access the Backend API

The backend API will be available at [http://localhost:32001](http://localhost:32001).

---

**Note:**  
These manifests and instructions are for local development only.  
**Do not use in production.**