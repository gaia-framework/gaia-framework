# Local Standalone Kubernetes

These manifests preserve GAIA's simplest Kubernetes topology: one combined API
and worker process, SQLite on a PVC, memory queues, and no Redis. The same PVC
stores private filesystem media under `/var/lib/gaia/blobs`. They are a
compatibility example, not the production distributed deployment.
Do not increase its replica count or add an HPA; use the distributed Helm
profile when horizontal scaling is required.

Create an ignored `gaia-backend-env` Secret containing the initial owner,
authentication secrets, and a stable, randomly generated
`BLOB_STORAGE_DELIVERY_SIGNING_KEY` of at least 32 characters, apply
the manifest in an isolated namespace, then use a port-forward:

```powershell
kubectl create namespace gaia-standalone
kubectl -n gaia-standalone create secret generic gaia-backend-env `
  --from-env-file=path\to\ignored.env
kubectl -n gaia-standalone apply -f infra/k8s/local/backend-deployment.local.yaml
kubectl -n gaia-standalone port-forward service/gaia-backend 3001:3001
```

After the first successful API startup, recreate the Secret without
`INITIAL_OWNER_EMAIL` and `INITIAL_OWNER_PASSWORD`. The owner and permanent
`owner_bootstrap` marker are stored on the database PVC. Stale values cannot
reopen bootstrap, but each API process warns while they remain configured.
Set `GAIA_AUTH_EMAIL_ENABLED=true` for bootstrap and retain it until the owner has another primary
sign-in method enabled by the deployment.

The example image is intentionally local. Set the Deployment image to an
immutable build available to the cluster. The automated and safer form of this
workflow is in `packages/backend-core/test/acceptance/kubernetes`.

Remove only the namespace you created:

```powershell
kubectl delete namespace gaia-standalone
```
