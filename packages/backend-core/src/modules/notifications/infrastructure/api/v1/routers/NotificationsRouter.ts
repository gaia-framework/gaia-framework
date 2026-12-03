import express from "express";
import { inject, injectable } from "inversify";
import NotificationTypes from "../../../di/types.js";
import { NotificationsController } from "../controllers/NotificationsController.js";

@injectable()
export class NotificationsRouter {
  public router = express.Router();

  constructor(
    @inject(NotificationTypes.NotificationsController)
    private readonly notificationsController: NotificationsController,
  ) {
    this.initializeRoutes();
  }

  private initializeRoutes() {
    this.router.get('/push/config', (req, res) => this.notificationsController.getPushConfig(req as any, res));
    this.router.get('/push/endpoints', (req, res) => this.notificationsController.listPushEndpoints(req as any, res));
    this.router.post('/push/endpoints', (req, res) => this.notificationsController.registerPushEndpoint(req as any, res));
    this.router.post('/push/endpoints/unregister', (req, res) => this.notificationsController.unregisterPushEndpointByDevice(req as any, res));
    this.router.delete('/push/endpoints/:endpointId', (req, res) => this.notificationsController.unregisterPushEndpoint(req as any, res));
    this.router.get('/preferences', (req, res) => this.notificationsController.getNotificationPreferences(req as any, res));
    this.router.patch('/preferences', (req, res) => this.notificationsController.updateNotificationPreferences(req as any, res));
    this.router.get('/', (req, res) => this.notificationsController.listNotifications(req as any, res));
    this.router.get('/:notificationId', (req, res) => this.notificationsController.getNotification(req as any, res));
    this.router.post('/', (req, res) => this.notificationsController.createNotification(req as any, res));
    this.router.post('/read-all', (req, res) => this.notificationsController.markAllNotificationsRead(req as any, res));
    this.router.patch('/:notificationId', (req, res) => this.notificationsController.updateNotification(req as any, res));
    this.router.post('/:notificationId/read', (req, res) => this.notificationsController.markNotificationRead(req as any, res));
    this.router.post('/:notificationId/unread', (req, res) => this.notificationsController.markNotificationUnread(req as any, res));
    this.router.post('/:notificationId/archive', (req, res) => this.notificationsController.archiveNotification(req as any, res));
    this.router.delete('/:notificationId', (req, res) => this.notificationsController.deleteNotification(req as any, res));
  }
}