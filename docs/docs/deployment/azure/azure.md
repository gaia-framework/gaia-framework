---
sidebar_position: 1
---

# Deploy GAIA on Azure

Use App Service for a containerized API with managed PostgreSQL. Choose AKS when you need separate worker deployments, Kubernetes storage and scheduling, or Helm-based releases. Both can run the same GAIA backend image. You can create Azure resources in the portal or use the [GAIA Infrastructure Terraform stacks and GitOps examples](https://github.com/gaia-framework/gaia-infrastructure).

## App Service

1. Provision a Linux App Service with network access to PostgreSQL and your chosen storage. Use durable object storage for attachments when workloads can restart or scale out. Use the [PostgreSQL guide](../postgresql.md) to configure the connection, TLS and migrations.
2. Deploy an immutable GAIA backend image. Configure the service to route HTTP to the backend's listening port (the stock app defaults to `3001`). Plan outbound connectivity for enabled model providers, integrations and any dedicated workers. If you use a private Azure Container Registry, give the App Service managed identity pull access to that repository. [Configure a Linux custom container](https://learn.microsoft.com/en-us/azure/app-service/configure-custom-container).
3. Set the canonical public frontend origin, API origin and API base path. Configure allowed web origins explicitly, including the Admin origin if you deploy that client. Provide the signing key ring and stable refresh/CSRF secrets before starting the API. [Authentication setup](../authentication-setup.md).
4. Run database migrations once for the release. On a new database, supply the initial owner credentials to the API, then remove them after the owner signs in. [First-owner setup](../owner-bootstrap.md).
5. Configure the App Service health check for `/health/ready`. Verify the running revision, readiness and sign-in through your HTTPS origins. For multiple API replicas, configure the shared database, distributed coordination, storage and workers before scaling. [Multi-instance deployment](../multi-instance.md).

The user and Admin frontends are separate images. The shipped web containers read public `VITE_*` settings at startup through `env-config.js`. Configure each image for the intended API, browser origin and authentication options. Keep provider credentials and signing keys in backend settings. [Container configuration](../overriding-containers.md).

## Use Key Vault for application settings

Enable a managed identity on the App Service and grant that identity **Key Vault Secrets User** on the vault or the appropriate narrower scope when using Azure RBAC. Ensure the app can reach the vault, including private endpoints and DNS if enabled. Create a vault secret, then set the corresponding GAIA environment setting to a Key Vault reference. For example, the value of `INITIAL_OWNER_PASSWORD` during initial bootstrap can be:

```text
@Microsoft.KeyVault(VaultName=example-vault;SecretName=gaia-initial-owner-password)
```

Check the reference status in App Service. Grant each worker identity access only to the secrets its process needs. Follow GAIA's rotation procedure for coordinated keys shared across API instances and workers. [App Service Key Vault references](https://learn.microsoft.com/en-us/azure/app-service/app-service-key-vault-references) · [GAIA authentication keys](../authentication-setup.md).

## AKS

Provision a cluster, an ingress or Gateway, persistent storage and a private secret-delivery mechanism. Install the [GAIA backend Helm chart](https://github.com/gaia-framework/gaia-framework/tree/HEAD/charts/gaia-backend) using an environment-specific values file. The backend chart supports an external database, shared coordination and separate workers. Add the optional voice media chart when deploying realtime media workers. The infrastructure repository provides a starting point for AKS and Argo CD. [Kubernetes installation](../kubernetes.md) · [Argo CD](../argocd.md) · [GAIA Infrastructure](https://github.com/gaia-framework/gaia-infrastructure).

For Microsoft account authentication, configure the API and browser registrations separately from the identity the workload uses to access Azure resources. [Microsoft Entra setup](./azure-ms-entra.md).
