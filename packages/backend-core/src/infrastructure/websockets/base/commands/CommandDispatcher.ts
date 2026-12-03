/**
 * Interface representing a command dispatcher.
 *
 * @template TCommand - The type of the command.
 * @template TContext - The type of the context.
 */
export interface CommandDispatcher<TCommand, TContext> {
  /**
   * Retrieves a command by its prefix.
   *
   * @param prefix - The prefix of the command to retrieve.
   * @returns The command associated with the given prefix, or `undefined` if no such command exists.
   */
  getCommand(prefix: string): TCommand | undefined;

  /**
   * Checks if a command exists for the given prefix.
   *
   * @param prefix - The prefix of the command to check.
   * @returns `true` if a command exists for the given prefix, otherwise `false`.
   */
  hasCommand(prefix: string): boolean;

  /**
   * Executes a command with the given prefix and context.
   *
   * @param prefix - The prefix of the command to execute.
   * @param context - The context in which to execute the command.
   * @param callback - An optional callback function to be called with the result of the command execution.
   * @returns A promise that resolves with the result of the command execution.
   */
  execute(prefix: string, context: TContext, callback?: (data: any) => void): Promise<any>;
}