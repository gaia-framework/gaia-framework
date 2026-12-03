# Legacy local Helm example

This directory contains an older local deployment example. For new installations,
use the maintained chart at [`charts/gaia-backend`](../../charts/gaia-backend/README.md)
and the [Kubernetes installation guide](../../docs/docs/deployment/kubernetes.md).

The maintained guide covers image preparation, authentication secrets, database
migrations, initial-owner setup, storage, readiness, HTTPS and frontend routing.
Its examples support standalone and distributed deployments.

For GitOps deployment, see [Argo CD](../../docs/docs/deployment/argocd.md). Do not
apply this directory's older Secret or database examples to a new deployment
without reconciling them with the current chart and authentication configuration.
