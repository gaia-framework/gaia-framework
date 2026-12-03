/**
 * Represents a command that can be executed with context of type TContext.
 */
export interface Command<TContext> {
  /**
   * Executes the command with the given context.
   * @param context The context to execute the command with.
   * @returns A Promise that resolves when the command has finished executing.
   */
  execute(context: TContext): Promise<any>;
}