export const WebhookTypes = {
  WebhookDeliveryAppService: Symbol.for("WebhookDeliveryAppService"),
  WebhookDeliveryDao: Symbol.for("WebhookDeliveryDao"),
  WebhookDeliveryRepository: Symbol.for("WebhookDeliveryRepository"),
  WebhookController: Symbol.for('WebhookController'),
  WebhookRouter: Symbol.for('WebhookRouter'),
  WebhookProviderHandlers: Symbol.for("WebhookProviderHandlers"),
  WebhookJobProcessor: Symbol.for("WebhookJobProcessor"),
  WebhookJobQueue: Symbol.for("WebhookJobQueue"),
  GithubWebhookService: Symbol.for("GithubWebhookService"),
  WebhookAppService: Symbol.for("WebhookAppService"),
}