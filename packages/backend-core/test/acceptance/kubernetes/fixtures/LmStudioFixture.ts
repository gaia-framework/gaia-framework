import http, { type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';

interface FixtureRequest {
    input?: unknown;
    stream?: unknown;
}

interface FixtureMessage {
    type: 'message';
    content: Array<{
        type: 'output_text';
        text: string;
    }>;
}

interface FixtureFunctionCall {
    type: 'function_call';
    id: string;
    call_id: string;
    name: string;
    arguments: string;
}

type FixtureOutput = Array<FixtureMessage | FixtureFunctionCall>;

type FunctionOutcome = 'missing' | 'succeeded' | 'missing_user' | 'missing_session' | 'missing_owner' | 'authorization' | 'tool_registry' | 'routing_unknown' | 'tool_error';

function isFunctionOutput(value: unknown): value is {
    type: 'function_call_output';
    output?: unknown;
} {
    return typeof value === 'object' && value !== null && 'type' in value && value.type === 'function_call_output';
}

function parseRequest(text: string): FixtureRequest {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null || Array.isArray(value))
        throw new Error('invalid_request');
    return { input: 'input' in value ? value.input : undefined, stream: 'stream' in value ? value.stream : undefined };
}

const sleep = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));

function readBody(request: IncomingMessage): Promise<string> {
    return new Promise<string>((resolve, reject) => {
        let body = "";
        request.setEncoding("utf8");
        request.on("data", (chunk: string) => {
            body += chunk;
            if (body.length > 1000000) {
                reject(new Error("request_too_large"));
                request.destroy();
            }
        });
        request.on("end", () => resolve(body));
        request.on("error", reject);
    });
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
}

function inputText(input: unknown): string {
    return JSON.stringify(input ?? []);
}

function completedResponse(text = "GAIA distributed acceptance completed.", output?: FixtureOutput) {
    return {
        id: "gaia_acceptance_response",
        created_at: Math.floor(Date.now() / 1000),
        status: "completed",
        model: "gaia-acceptance",
        output: output ?? [{
                type: "message",
                content: [{ type: "output_text", text }],
            }],
        usage: { input_tokens: 12, output_tokens: 6, total_tokens: 18 },
    };
}

function isLocalAgentRoutingRequest(body: FixtureRequest): boolean {
    return inputText(body.input).includes("[gaia-route-local-agent]");
}

function hasFunctionOutput(body: FixtureRequest): boolean {
    return Array.isArray(body.input)
        && body.input.some(isFunctionOutput);
}

function classifyFunctionOutput(body: FixtureRequest): FunctionOutcome {
    const input: unknown[] = Array.isArray(body.input) ? body.input : [];
    const item = input.find(isFunctionOutput);
    if (!item || typeof item.output !== "string" || !item.output.trim())
        return "missing";
    const output = item.output.trim();
    try {
        const parsed: unknown = JSON.parse(output);
        if (parsed && typeof parsed === "object" && 'error' in parsed && typeof parsed.error === "string") {
            return classifyExplicitError(parsed.error);
        }
        if (parsed && typeof parsed === "object" && 'ok' in parsed && parsed.ok === false) {
            const error = 'error' in parsed ? parsed.error : undefined;
            if (error && typeof error === "object" && 'message' in error && typeof error.message === "string") {
                return classifyExplicitError(error.message);
            }
            return "tool_error";
        }
        if (typeof parsed !== "string" || !isExplicitError(parsed))
            return "succeeded";
        return classifyExplicitError(parsed);
    }
    catch {
        if (!isExplicitError(output))
            return "succeeded";
        return classifyExplicitError(output);
    }
}

function isExplicitError(value: string): boolean {
    const output = value.toLowerCase();
    return output.startsWith("error executing tool call")
        || output.startsWith("failed to execute")
        || output.startsWith("no tool found")
        || output.startsWith("error:");
}

function classifyExplicitError(value: string): Exclude<FunctionOutcome, 'missing' | 'succeeded'> {
    const output = value.toLowerCase();
    if (output.includes("user id"))
        return "missing_user";
    if (output.includes("no local agent session"))
        return "missing_session";
    if (output.includes("not connected") || output.includes("no socket owner"))
        return "missing_owner";
    if (output.includes("does not support") || output.includes("permission"))
        return "authorization";
    if (output.includes("no tool found"))
        return "tool_registry";
    if (output.includes("outcome_unknown"))
        return "routing_unknown";
    return "tool_error";
}

function localAgentToolResponse() {
    return completedResponse("", [{
            type: "function_call",
            id: "gaia_acceptance_function",
            call_id: "gaia_acceptance_call",
            name: "local_agent_get_current_working_directory",
            arguments: "{}",
        }]);
}

const testPage = `<!doctype html><meta charset="utf-8"><title>Computer acceptance</title>
<style>body{font:24px sans-serif;margin:40px;height:240vh}button,input{font:inherit}
#click-mark,#type-mark{display:inline-block;width:128px;height:64px;vertical-align:middle}
#click-mark{background:#3050d0}#click-mark:active{border-color:black}#type-mark{background:#51366e}
#click-mark.confirmed{background:#00d858}#type-mark.confirmed{background:#e030c8}</style>
<h1>Computer acceptance</h1><button id="click-mark" onclick="this.classList.add('confirmed');this.textContent='Clicked'">Click</button>
<label>Review notes <input id="notes" oninput="document.getElementById('type-mark').classList.toggle('confirmed',this.value==='K3s-QA')"></label>
<span id="type-mark" aria-label="Typing indicator"></span><p style="margin-top:100vh">Scroll reached</p>`;

interface ComputerScenario {
    nonce: string;
    owner: string;
    mode: 'QA' | 'READ' | 'FILE';
    runId?: string;
    marker?: string;
}

function workspaceRunId(output: unknown): string | undefined {
    if (typeof output === 'string') {
        try { return workspaceRunId(JSON.parse(output)); } catch { return undefined; }
    }
    if (!output || typeof output !== 'object') return undefined;
    if ('runId' in output && typeof output.runId === 'string' && /^[\da-f-]{36}$/i.test(output.runId)) return output.runId;
    for (const value of Object.values(output)) {
        const candidate = workspaceRunId(value);
        if (candidate) return candidate;
    }
    return undefined;
}

function retainedMarker(output: unknown): string {
    if (typeof output !== 'string') throw new Error('retained_marker_missing');
    const read: unknown = JSON.parse(output);
    if (!read || typeof read !== 'object' || !('content' in read) || typeof read.content !== 'string'
        || !/^gaia-retained-[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(read.content)) {
        throw new Error('retained_marker_missing');
    }
    return read.content;
}

function computerStep(scenario: ComputerScenario, step: number): FixtureOutput[number] {
    const { runId, owner, mode, nonce } = scenario;
    const file = '/workspace/retained-marker.txt';
    const steps: Array<[string, Record<string, unknown>]> = [];
    if (mode !== 'READ') steps.push(['workspace_gui_run_start', { userId: owner }]);
    const marker = 'gaia-retained-' + nonce;
    if (mode !== 'READ') steps.push(['workspace_write_file', { runId, path: file, content: marker }]);
    if (mode === 'QA') {
        steps.push(['workspace_write_file', { runId, path: '/workspace/review.html', content: testPage }],
            ['workspace_gui_keypress', { runId, keys: ['ctrl', 'l'] }],
            ['workspace_gui_type', { runId, text: 'file:///workspace/review.html' }],
            ['workspace_gui_keypress', { runId, keys: ['Return'] }],
            ['approval_required_calculator', { left: 1, right: 1, operation: 'add' }]);
    } else {
        steps.push(['workspace_read_file', { runId, path: file }]);
        if (mode === 'FILE') {
            const artifact = `artifacts/retained-${nonce}.txt`;
            steps.push(['workspace_write_file', { runId, path: '/workspace/' + artifact, content: marker }],
                ['workspace_artifacts_publish', { runId, artifacts: [{ path: artifact }] }]);
        }
    }
    steps.push(['workspace_run_finish', { runId }]);
    const action = steps[step];
    if (!action) {
        const text = mode === 'QA' ? 'Desktop review finished.' : 'Retained marker: ' + scenario.marker;
        return { type: 'message', content: [{ type: 'output_text', text }] };
    }
    const id = `call_computer_${nonce}_${step}`;
    return { type: 'function_call', id, call_id: id, name: action[0], arguments: JSON.stringify(action[1]) };
}

function advanceComputer(scenario: ComputerScenario, step: number, output: { type: 'function_call_output'; output?: unknown }) {
    if (classifyFunctionOutput({ input: [output] }) !== 'succeeded') throw new Error('computer_tool_failed');
    if (step === 0 && scenario.mode !== 'READ') {
        scenario.runId = workspaceRunId(output.output);
        if (!scenario.runId) throw new Error('workspace_start_failed');
    }
    if ((scenario.mode === 'READ' && step === 0) || (scenario.mode === 'FILE' && step === 2)) {
        const marker = retainedMarker(output.output);
        if (scenario.mode === 'FILE' && marker !== 'gaia-retained-' + scenario.nonce) throw new Error('retained_marker_mismatch');
        scenario.marker = marker;
    }
    return computerStep(scenario, step + 1);
}

function computerResponses() {
    const cases = new Map<string, ComputerScenario>();
    return (body: FixtureRequest): FixtureOutput[number] | undefined => {
        const newestFirst = Array.isArray(body.input) ? [...body.input].reverse() : [];
        const latestUser = newestFirst.find(item => item?.role === 'user');
        const prompt = inputText(latestUser ?? body.input);
        const tag = /GAIA-K3S-(QA|READ|FILE) ([\da-f-]{36}) ([\da-f-]{36})(?: ([\da-f-]{36}))?/i.exec(prompt);
        const output = newestFirst.find(isFunctionOutput);
        const call = output && 'call_id' in output && typeof output.call_id === 'string'
            ? /^call_computer_([\da-f-]{36})_(\d+)$/i.exec(output.call_id) : undefined;
        const nonceKey = tag?.[3].toLowerCase();
        const pending = call ? cases.get(call[1].toLowerCase()) : undefined;
        if (output && call && pending && (!tag || nonceKey === call[1].toLowerCase())) {
            return advanceComputer(pending, Number(call[2]), output);
        }
        if (!tag || !nonceKey) return undefined;
        if (!cases.has(nonceKey) && cases.size >= 1000) throw new Error('fixture_scenario_limit');
        const mode = tag[1].toUpperCase() as ComputerScenario['mode'];
        if (mode === 'READ' && !tag[4]) throw new Error('attached_workspace_id_required');
        const scenario = { mode, owner: tag[2], nonce: tag[3], runId: mode === 'READ' ? tag[4] : undefined };
        cases.set(nonceKey, scenario);
        return computerStep(scenario, 0);
    };
}

function streamBenchmarkCount(body: FixtureRequest): number {
    const input = inputText(body.input);
    const prefix = "[gaia-stream-benchmark:";
    const start = input.indexOf(prefix);
    if (start < 0)
        return 0;
    const valueStart = start + prefix.length;
    const valueEnd = input.indexOf("]", valueStart);
    if (valueEnd < 0)
        return 0;
    const value = input.slice(valueStart, valueEnd);
    if (!/^\d{1,4}$/.test(value))
        return 0;
    return Math.min(5000, Number(value));
}

async function sendStream(response: ServerResponse, body: FixtureRequest): Promise<void> {
    response.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
    });
    const delayed = inputText(body.input).includes("[gaia-delay]");
    if (delayed)
        await sleep(30000);
    const benchmarkCount = streamBenchmarkCount(body);
    if (benchmarkCount > 0) {
        for (let index = 0; index < benchmarkCount; index += 1) {
            response.write(`data: ${JSON.stringify({
                type: "response.output_text.delta",
                delta: "x",
            })}\n\n`);
        }
        response.write(`data: ${JSON.stringify({
            type: "response.completed",
            response: completedResponse("x".repeat(benchmarkCount)),
        })}\n\n`);
        response.end();
        return;
    }
    response.write(`data: ${JSON.stringify({
        type: "response.output_text.delta",
        delta: "GAIA distributed ",
    })}\n\n`);
    await sleep(50);
    response.write(`data: ${JSON.stringify({
        type: "response.output_text.delta",
        delta: "acceptance completed.",
    })}\n\n`);
    response.write(`data: ${JSON.stringify({
        type: "response.completed",
        response: completedResponse(),
    })}\n\n`);
    response.end();
}

function sendComputerResponse(response: ServerResponse, body: FixtureRequest, scenario: FixtureOutput[number]): void {
    const result = { ...completedResponse('', [scenario]), id: 'resp_' + randomUUID() };
    if (!body.stream) {
        sendJson(response, 200, result);
        return;
    }
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const event = scenario.type === 'function_call'
        ? { type: 'response.output_item.done', output_index: 0, item: scenario }
        : { type: 'response.output_text.delta', delta: scenario.content[0].text };
    response.write('data: ' + JSON.stringify(event) + '\n\n');
    response.end('data: ' + JSON.stringify({ type: 'response.completed', response: result }) + '\n\n');
}

function sendLocalAgentResponse(response: ServerResponse, body: FixtureRequest): void {
    if (!hasFunctionOutput(body)) {
        sendJson(response, 200, localAgentToolResponse());
        return;
    }
    const outcome = classifyFunctionOutput(body);
    sendJson(response, 200, completedResponse(outcome === "succeeded"
        ? "GAIA routed local agent command completed."
        : `GAIA routed local agent command failed (${outcome}).`));
}

export function createLmStudioFixtureServer(): Server {
    const nextComputerOutput = computerResponses();
    return http.createServer(async (request, response) => {
        if (request.method === "GET" && request.url === "/health") {
            sendJson(response, 200, { status: "ok" });
            return;
        }
        if (request.method === "GET" && request.url === "/api/v1/models") {
            sendJson(response, 200, {
                models: [{
                        key: "gaia-acceptance",
                        display_name: "GAIA Acceptance",
                        type: "llm",
                        max_context_length: 32768,
                        capabilities: { vision: true, reasoning: true, trained_for_tool_use: true },
                        loaded_instances: [{ config: { context_length: 32768 } }],
                    }],
            });
            return;
        }
        if (request.method !== "POST" || (request.url !== "/v1/responses" && request.url !== "/openai/v1/responses")) {
            sendJson(response, 404, { error: "not_found" });
            return;
        }
        try {
            const body = parseRequest(await readBody(request));
            const scenario = nextComputerOutput(body);
            if (scenario) {
                sendComputerResponse(response, body, scenario);
                return;
            }
            if (body.stream) {
                await sendStream(response, body);
                return;
            }
            if (isLocalAgentRoutingRequest(body)) {
                sendLocalAgentResponse(response, body);
                return;
            }
            if (inputText(body.input).includes("[gaia-delay]"))
                await sleep(30000);
            sendJson(response, 200, completedResponse());
        }
        catch {
            if (!response.headersSent)
                sendJson(response, 400, { error: "invalid_request" });
            else
                response.destroy();
        }
    });
}

if (import.meta.main) {
    createLmStudioFixtureServer().listen(1234, '0.0.0.0');
}
