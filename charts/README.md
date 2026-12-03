# GAIA Helm Charts

Start with the [Kubernetes installation guide](../docs/docs/deployment/kubernetes.md).

| Chart | When to use it |
| --- | --- |
| [gaia-backend](./gaia-backend/README.md) | Deploy the API alone or with its workers, with one combined pod or separate deployments. Start from the [values examples](./gaia-backend/examples/README.md). |
| [gaia-voice-media](./gaia-voice-media/README.md) | Run external media workers. Enable `voiceMedia.enabled` on the backend chart, or install this chart separately when the media service has its own release. |

The examples cover standalone and distributed values, runtime ConfigMap
ownership, externally managed Secrets, immutable images, health verification,
Gateway API, and Argo CD. Detailed operational guidance is available in the
[Argo CD guide](../docs/docs/deployment/argocd.md) and
[multi-instance guide](../docs/docs/deployment/multi-instance.md). See the
[release channels](../docs/docs/deployment/versioning.md) for image and chart versioning. The [GAIA Infrastructure repository](https://github.com/gaia-framework/gaia-infrastructure) provides Terraform and GitOps examples for provisioning the underlying platform.
