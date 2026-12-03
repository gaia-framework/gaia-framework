import assert from "node:assert/strict";
import { it as test } from "mocha";
import { hasCompletedToolGroundedAnswer } from "../../acceptance/kubernetes/support/routingMessageAssertions.ts";
test("accepts a completed tool invocation followed by final text", () => {
    assert.equal(hasCompletedToolGroundedAnswer([{
            role: "assistant",
            content: [
                {
                    type: "tool_invocation",
                    functionName: "local_agent_get_current_working_directory",
                    status: "completed",
                    displayResult: { value: { path: "/workspace" } },
                },
                { type: "text", text: "The connected device returned its working directory." },
            ],
        }]), true);
});
test("rejects failed or unfinished tool invocations", () => {
    for (const status of ["failed", "in_progress", undefined]) {
        assert.equal(hasCompletedToolGroundedAnswer([{
                role: "assistant",
                content: [
                    {
                        type: "tool_invocation",
                        functionName: "local_agent_get_current_working_directory",
                        status,
                    },
                    { type: "text", text: "A response exists." },
                ],
            }]), false);
    }
});
test("rejects missing or empty final assistant text", () => {
    for (const text of ["", "   ", undefined]) {
        assert.equal(hasCompletedToolGroundedAnswer([{
                role: "assistant",
                content: [
                    {
                        type: "tool_invocation",
                        functionName: "local_agent_get_current_working_directory",
                        status: "completed",
                    },
                    { type: "text", text },
                ],
            }]), false);
    }
});
test("does not combine unrelated assistant messages", () => {
    assert.equal(hasCompletedToolGroundedAnswer([
        {
            role: "assistant",
            content: [{
                    type: "tool_invocation",
                    functionName: "local_agent_get_current_working_directory",
                    status: "completed",
                }],
        },
        {
            role: "assistant",
            content: [{ type: "text", text: "Unrelated text." }],
        },
    ]), false);
});
test("rejects a completed invocation that contains a tool error", () => {
    assert.equal(hasCompletedToolGroundedAnswer([{
            role: "assistant",
            content: [
                {
                    type: "tool_invocation",
                    functionName: "local_agent_get_current_working_directory",
                    status: "completed",
                    displayResult: {
                        value: { error: "No tool found to handle function" },
                    },
                },
                { type: "text", text: "A response exists." },
            ],
        }]), false);
});
test("rejects a different completed tool", () => {
    assert.equal(hasCompletedToolGroundedAnswer([{
            role: "assistant",
            content: [
                {
                    type: "tool_invocation",
                    functionName: "unrelated_tool",
                    status: "completed",
                },
                { type: "text", text: "A response exists." },
            ],
        }]), false);
});
