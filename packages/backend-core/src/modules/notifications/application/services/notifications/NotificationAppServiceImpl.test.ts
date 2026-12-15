import { expect } from "chai";
import sinon from "sinon";
import { rejects } from "node:assert/strict";
import { NotificationAppServiceImpl } from "./NotificationAppServiceImpl.js";
import { NotificationRepository } from "../../../domain/ports/repositories/NotificationRepository.js";
import { UserEventDispatcher } from "../../../../../core/domain/services/user-events/UserEventDispatcher.js";
import { LoggerService } from "../../../../../core/domain/ports/services/LoggerService.js";
import { PushDeliveryService } from '../push/PushDeliveryService.js';

describe("NotificationAppServiceImpl", () => {
  const buildNotification = () => ({
    id: "notification-1",
    userId: "user-1",
    type: "scheduled_task.completed",
    title: "Scheduled task completed",
    preview: "Scheduled task finished successfully.",
    body: null,
    read: true,
    archived: false,
    priority: "normal" as const,
    action: null,
    sourceType: "scheduled_task",
    sourceId: "task-1",
    metadata: null,
    createdAt: new Date("2026-04-17T17:36:40.289Z"),
    updatedAt: new Date("2026-04-17T17:36:41.000Z"),
    readAt: new Date("2026-04-17T17:36:41.000Z"),
    archivedAt: null,
  });

  const buildMarkAllReadResult = () => ({
    updatedCount: 3,
    unreadCount: 0,
    updatedAt: new Date("2026-04-17T17:36:41.000Z"),
  });

  const pendingInsight = () => {
    const notification = { ...buildNotification(), type: "insight.available" };
    let pending: "push" | null = "push";
    const repository = {
      createOrGet: async () => ({ notification, pending }),
      advanceCreationDelivery: async (owner: string, id: string, from: "push", next: null) => {
        if (owner !== notification.userId || id !== notification.id || pending !== from) return false;
        pending = next;
        return true;
      },
    } as unknown as NotificationRepository;
    const push = sinon.stub<Parameters<PushDeliveryService["deliverNotification"]>, Promise<void>>().resolves();
    const report = sinon.spy();
    const service = new NotificationAppServiceImpl(
      repository, { deliverNotification: push }, {} as UserEventDispatcher, {} as LoggerService,
    );
    const send = (allowed = async () => true) =>
      service.createNotificationOnce(notification.id, notification, allowed, report);
    return { send, push, report, pending: () => pending };
  };

  it("retires a pending push after revocation without sending or replaying it", async () => {
    const { send, push, report, pending } = pendingInsight();
    await send(async () => false);
    await send();
    expect(push.called).to.equal(false);
    expect(report.calledOnceWithExactly("suppressed")).to.equal(true);
    expect(pending()).to.equal(null);
  });

  it("allows overlapping Insights workers to hand off the same push just once", async () => {
    const { send, push, pending } = pendingInsight();
    const allowed = sinon.stub().resolves(true);
    await Promise.all([send(allowed), send(allowed)]);
    expect(allowed.callCount).to.equal(2);
    expect(push.callCount).to.equal(1);
    expect(pending()).to.equal(null);
  });

  it("keeps the push retryable if the preflight check fails before handoff", async () => {
    const { send, push, pending } = pendingInsight();
    await rejects(send(async () => { throw new Error("policy unavailable"); }), /policy unavailable/);
    expect(pending()).to.equal("push");
    expect(push.called).to.equal(false);
    await send();
    expect(push.callCount).to.equal(1);
  });

  it("never replays an uncertain Insights handoff or infers provider acceptance", async () => {
    const { send, push, report } = pendingInsight();
    push.rejects(new Error("lost response"));
    await rejects(send(), /lost response/);
    await send();
    expect(push.callCount).to.equal(1);
    expect(report.called).to.equal(false);
  });

  it("preserves an explicit push failure across Insights retries", async () => {
    const { send, push, report } = pendingInsight();
    push.callsFake(async (_notification, status) => status?.("failed"));
    await send();
    await send();
    expect(push.callCount).to.equal(1);
    expect(report.calledOnceWithExactly("failed")).to.equal(true);
  });

  it("resumes a failed creation event and an interrupted push without inserting another alert", async () => {
    const notification = buildNotification();
    let pending: "event" | "push" | null = "event";
    const repository = {
      createOrGet: async () => ({ notification, pending }),
      advanceCreationDelivery: async (_owner: string, _id: string, from: typeof pending, next: typeof pending) => {
        if (pending !== from) return false;
        pending = next;
        return true;
      },
    } as unknown as NotificationRepository;
    const dispatch = sinon.stub().resolves();
    dispatch.onFirstCall().rejects(new Error("event unavailable"));
    const push = sinon.stub().resolves();
    push.onFirstCall().rejects(new Error("provider unavailable"));
    const service = new NotificationAppServiceImpl(repository, { deliverNotification: push } as unknown as PushDeliveryService,
      { dispatch } as unknown as UserEventDispatcher, { info() {} } as unknown as LoggerService);

    await rejects(service.createNotificationOnce(notification.id, notification), /event unavailable/);
    await rejects(service.createNotificationOnce(notification.id, notification), /provider unavailable/);
    await service.createNotificationOnce(notification.id, notification);
    await service.createNotificationOnce(notification.id, notification);
    expect(dispatch.getCalls().map(call => call.args[0].id)).to.deep.equal([notification.id, notification.id]);
    expect(push.callCount).to.equal(2);
    expect(pending).to.equal(null);
  });

  it("does not block markNotificationRead on notification event dispatch", async () => {
    const notificationRepository = {
      create: sinon.stub(),
      listForUser: sinon.stub(),
      countUnreadForUser: sinon.stub(),
      getByIdForUser: sinon.stub(),
      update: sinon.stub(),
      setReadState: sinon.stub().resolves(buildNotification()),
      setArchivedState: sinon.stub(),
      delete: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<NotificationRepository>;
    const userEventDispatcher = {
      getDispatchMode: sinon.stub().returns("durable"),
      dispatch: sinon.stub().returns(new Promise(() => {})),
    } as unknown as sinon.SinonStubbedInstance<UserEventDispatcher>;
    const loggerService = {
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
      debug: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    const pushDeliveryService = {
      deliverNotification: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<PushDeliveryService>;
    const service = new NotificationAppServiceImpl(notificationRepository, pushDeliveryService, userEventDispatcher, loggerService);

    const outcome = await Promise.race([
      service.markNotificationRead("user-1", "notification-1").then(() => "resolved"),
      new Promise<"timed-out">((resolve) => setTimeout(() => resolve("timed-out"), 25)),
    ]);

    expect(outcome).to.equal("resolved");
    sinon.assert.calledOnce(notificationRepository.setReadState as sinon.SinonStub);
    sinon.assert.calledOnce(userEventDispatcher.dispatch as sinon.SinonStub);
  });

  it("dispatches a notification.all_read event when markAllNotificationsRead updates notifications", async () => {
    const result = buildMarkAllReadResult();
    const notificationRepository = {
      create: sinon.stub(),
      listForUser: sinon.stub(),
      countUnreadForUser: sinon.stub(),
      markAllRead: sinon.stub().resolves(result),
      getByIdForUser: sinon.stub(),
      update: sinon.stub(),
      setReadState: sinon.stub(),
      setArchivedState: sinon.stub(),
      delete: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<NotificationRepository>;
    const userEventDispatcher = {
      getDispatchMode: sinon.stub().returns("durable"),
      dispatch: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserEventDispatcher>;
    const loggerService = {
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
      debug: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    const pushDeliveryService = {
      deliverNotification: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<PushDeliveryService>;
    const service = new NotificationAppServiceImpl(notificationRepository, pushDeliveryService, userEventDispatcher, loggerService);

    const outcome = await service.markAllNotificationsRead("user-1");

    expect(outcome).to.equal(result);
    sinon.assert.calledOnce(notificationRepository.markAllRead as sinon.SinonStub);
    sinon.assert.calledWithMatch(userEventDispatcher.dispatch as sinon.SinonStub, sinon.match({
      userId: "user-1",
      family: "notification",
      type: "notification.all_read",
      payload: sinon.match({
        updatedCount: 3,
        unreadCount: 0,
      }),
    }));
  });

  it("logs and still returns when async notification dispatch fails", async () => {
    const notification = buildNotification();
    const notificationRepository = {
      create: sinon.stub(),
      listForUser: sinon.stub(),
      countUnreadForUser: sinon.stub(),
      getByIdForUser: sinon.stub(),
      update: sinon.stub(),
      setReadState: sinon.stub().resolves(notification),
      setArchivedState: sinon.stub(),
      delete: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<NotificationRepository>;
    const userEventDispatcher = {
      getDispatchMode: sinon.stub().returns("durable"),
      dispatch: sinon.stub().rejects(new Error("dispatch failed")),
    } as unknown as sinon.SinonStubbedInstance<UserEventDispatcher>;
    const loggerService = {
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
      debug: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    const pushDeliveryService = {
      deliverNotification: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<PushDeliveryService>;
    const service = new NotificationAppServiceImpl(notificationRepository, pushDeliveryService, userEventDispatcher, loggerService);

    const result = await service.markNotificationRead("user-1", "notification-1");
    await Promise.resolve();

    expect(result).to.equal(notification);
    sinon.assert.calledWithMatch(
      loggerService.warn as sinon.SinonStub,
      "[NotificationAppService] Failed to dispatch notification event asynchronously",
      sinon.match({
        context: "markNotificationRead",
        userId: "user-1",
        type: "notification.read",
        notificationId: "notification-1",
        error: "dispatch failed",
      }),
    );
  });

  it('does not block createNotification on push delivery', async () => {
    const notification = buildNotification();
    notification.read = false;
    const notificationRepository = {
      create: sinon.stub().resolves(notification),
      listForUser: sinon.stub(),
      countUnreadForUser: sinon.stub(),
      getByIdForUser: sinon.stub(),
      update: sinon.stub(),
      setReadState: sinon.stub(),
      setArchivedState: sinon.stub(),
      delete: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<NotificationRepository>;
    const pushDeliveryService = {
      deliverNotification: sinon.stub().returns(new Promise(() => {})),
    } as unknown as sinon.SinonStubbedInstance<PushDeliveryService>;
    const userEventDispatcher = {
      getDispatchMode: sinon.stub().returns("durable"),
      dispatch: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserEventDispatcher>;
    const loggerService = {
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
      debug: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    const service = new NotificationAppServiceImpl(notificationRepository, pushDeliveryService, userEventDispatcher, loggerService);

    const outcome = await Promise.race([
      service.createNotification({
        userId: notification.userId,
        type: notification.type,
        title: notification.title,
        preview: notification.preview,
      }).then(() => 'resolved'),
      new Promise<'timed-out'>((resolve) => setTimeout(() => resolve('timed-out'), 25)),
    ]);

    expect(outcome).to.equal('resolved');
  });
});
