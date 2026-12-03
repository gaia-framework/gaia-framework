import { SharedTypes } from '../../../../shared/di/types.js';

const NotificationTypes = {
  NotificationsRouter: Symbol.for('NotificationsRouter'),
  NotificationsController: Symbol.for('NotificationsController'),
  NotificationAppService: SharedTypes.NotificationAppService,
  NotificationPreferenceAppService: Symbol.for('NotificationPreferenceAppService'),
  NotificationPushEndpointAppService: Symbol.for('NotificationPushEndpointAppService'),
  ConversationResponseNotificationService: SharedTypes.ConversationResponseNotificationService,
  ToolApprovalNotificationService: SharedTypes.ToolApprovalNotificationService,
  PushDeliveryService: Symbol.for('PushDeliveryService'),
  PushDeliveryProvider: Symbol.for('PushDeliveryProvider'),
  NotificationRepository: Symbol.for('NotificationRepository'),
  NotificationPushEndpointRepository: Symbol.for('NotificationPushEndpointRepository'),
  NotificationDao: Symbol.for('NotificationDao'),
  NotificationPushEndpointDao: Symbol.for('NotificationPushEndpointDao'),
};

export default NotificationTypes;