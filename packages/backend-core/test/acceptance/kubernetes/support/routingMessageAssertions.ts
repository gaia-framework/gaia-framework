function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object';
}
export function hasCompletedToolGroundedAnswer(messages: unknown): boolean {
    if (!Array.isArray(messages))
        return false;
    return messages.some((message) => {
        if (!isRecord(message) || message.role !== "assistant" || !Array.isArray(message.content)) {
            return false;
        }
        const completedToolInvocation = message.content.some((item) => isRecord(item) && item.type === "tool_invocation"
            && item.functionName === "local_agent_get_current_working_directory"
            && item.status === "completed"
            && !hasToolError(isRecord(item.displayResult) ? item.displayResult.value : undefined));
        const finalText = message.content.some((item) => isRecord(item) && item.type === "text"
            && typeof item.text === "string"
            && item.text.trim().length > 0);
        return completedToolInvocation && finalText;
    });
}
function hasToolError(value: unknown): boolean {
    return isRecord(value)
        && typeof value.error === "string"
        && value.error.trim().length > 0;
}
