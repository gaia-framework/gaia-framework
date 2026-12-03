import type { RedisClientType, RedisClusterType } from 'redis';

export type RedisConnection = RedisClientType | RedisClusterType;

export interface RedisClientManager {
  getClient(): RedisConnection;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  isConnected(): boolean;
}