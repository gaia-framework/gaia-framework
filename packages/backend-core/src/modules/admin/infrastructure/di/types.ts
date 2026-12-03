const AdminTypes = {
  AdminRouter: Symbol.for("AdminRouter"),
  AdminController: Symbol.for("AdminController"),
  AdminAppService: Symbol.for("AdminAppService"),
  BotServiceCredentialStore: Symbol.for('BotServiceCredentialStore'),
  MetricsMiddleware: Symbol.for("MetricsMiddleware"),
}

export default AdminTypes;
