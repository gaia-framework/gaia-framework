/**
 * Interface representing a database client.
 * 
 * @interface DatabaseClient
 */
export interface DatabaseClient {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  isReady?(): Promise<boolean>;
}
