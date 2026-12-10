import type { ContextScope } from '../../../core/domain/models/projects/ContextScope.js';
import type { z } from 'zod';
import type { Watcher, WatcherCheck } from '../domain/Watcher.js';
import type { WatcherInputSchema, WatcherUpdateSchema } from './WatcherRequest.js';

export type WatcherRequest = z.infer<typeof WatcherInputSchema>;
export type WatcherUpdate = z.infer<typeof WatcherUpdateSchema>;
type NativeRule = Extract<WatcherRequest['observe'], { kind: 'device_rule' }>;
type ManagedSource = Exclude<WatcherRequest['observe'], NativeRule>
  | (Omit<NativeRule, 'deviceId'> & { deviceId?: string | null });

export type ManagedWatcher = Omit<Watcher, 'observe'> & {
  observe: ManagedSource;
  engine?: 'watcher' | 'device_rule';
};

/** Supplied by the tool adapter from the server-issued invocation context. */
export interface WatcherCaller {
  reservedId?: string;
  conversationId?: string;
  contextScope?: ContextScope;
  selectedFunctions?: readonly string[];
}

export interface WatcherManagement {
  create(userId: string, input: WatcherRequest, conversationId?: string, caller?: WatcherCaller): Promise<ManagedWatcher>;
  list(userId: string, caller?: WatcherCaller): Promise<ManagedWatcher[]>;
  get(userId: string, id: string, caller?: WatcherCaller): Promise<ManagedWatcher>;
  update(userId: string, id: string, changes: WatcherUpdate, caller?: WatcherCaller): Promise<ManagedWatcher>;
  pause(userId: string, id: string, caller?: WatcherCaller): Promise<ManagedWatcher>;
  resume(userId: string, id: string, caller?: WatcherCaller): Promise<ManagedWatcher>;
  remove(userId: string, id: string, caller?: WatcherCaller): Promise<void>;
  getCheck(userId: string, id: string, checkId: string, caller?: WatcherCaller): Promise<WatcherCheck>;
  history(userId: string, id: string, caller?: WatcherCaller): Promise<WatcherCheck[]>;
}
