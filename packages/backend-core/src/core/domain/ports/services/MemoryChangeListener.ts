/** Post-commit hint. The receiver must reconcile missed updates independently. */
export interface MemoryChangeListener {
  changed(userId: string): Promise<void>;
}
