import { expect } from "chai";
import { LocalAgentTool } from "./LocalAgentTool.js";

describe("LocalAgentTool", () => {
  it("exposes prefixed local-agent schemas", () => {
    const tool = new LocalAgentTool({} as any);
    const schemaNames = tool.getSchemas().map(schema => schema.name);

    expect(schemaNames).to.include("local_agent_init_session");
    expect(schemaNames).to.include("local_agent_list_sessions");
    expect(schemaNames).to.include("local_agent_get_session_status");
    expect(schemaNames).to.include("local_agent_get_display_info");
    expect(schemaNames).to.include("local_agent_execute_shell_command");
    expect(schemaNames).to.include("local_agent_read_file");
    expect(schemaNames).to.not.include("init_agent_session");
    expect(schemaNames).to.not.include("execute_shell_command");
  });

  it("publishes deterministic approval policy and device targeting", () => {
    const functions = new LocalAgentTool({} as any).getFunctions();
    const byName = new Map(functions.map(fn => [fn.schema.name, fn]));

    expect(byName.get("local_agent_execute_shell_command")?.approval).to.deep.equal({
      mode: "always",
      approvalCategory: "local_agent_shell",
      summary: "Allow this shell command on the connected device",
    });
    expect(byName.get("local_agent_write_file")?.approval?.approvalCategory).to.equal("local_agent_file_write");
    expect(byName.get("local_agent_mouse_click")?.approval?.approvalCategory).to.equal("local_agent_gui_input");
    expect(byName.get("local_agent_type_text")?.approval).to.deep.equal({
      mode: "always",
      approvalCategory: "local_agent_gui_input",
      summary: "Allow keyboard input on this connected device",
    });
    expect(byName.get("local_agent_keypress")?.approval?.approvalCategory).to.equal("local_agent_gui_input");
    expect(byName.get("local_agent_read_file")?.approval).to.deep.equal({ mode: "allow" });
    expect(byName.get("local_agent_take_screenshot")?.approval).to.deep.equal({ mode: "allow" });
    const shellFunction = byName.get("local_agent_execute_shell_command");
    expect(shellFunction).to.not.be.undefined;
    const shellProperties = shellFunction!.schema.parameters?.properties;
    expect(shellProperties?.deviceId).to.deep.include({
      type: "string",
    });
  });

  it("passes semantic keyboard arguments through to the local agent service", async () => {
    const service = {
      typeText: async (args: any, userId: string) => ({ operation: "type", args, userId }),
      keypress: async (args: any, userId: string) => ({ operation: "keypress", args, userId }),
    };
    const tool = new LocalAgentTool(service as any);

    expect(await tool.handle("local_agent_type_text", { text: "hello", deviceId: "device-1" }, "user-1"))
      .to.deep.equal({ operation: "type", args: { text: "hello", deviceId: "device-1" }, userId: "user-1" });
    expect(await tool.handle("local_agent_keypress", { keys: ["CTRL", "L"] }, "user-1"))
      .to.deep.equal({ operation: "keypress", args: { keys: ["CTRL", "L"] }, userId: "user-1" });
  });

  it("rejects old unprefixed function names", async () => {
    const service = {
      init: async () => "session-1",
      executeShellCommand: async () => "ok",
    };
    const tool = new LocalAgentTool(service as any);

    await expect(tool.handle("init_agent_session", {}, "user-1", "conversation-1")).to.be.rejectedWith(
      "Function init_agent_session is not supported"
    );
    await expect(tool.handle("execute_shell_command", { command: "echo hi" }, "user-1")).to.be.rejectedWith(
      "Function execute_shell_command is not supported"
    );
  });

  it("passes screenshot arguments through to the local agent service", async () => {
    const service = {
      takeScreenshot: async (args: any, userId: string) => ({ args, userId }),
    };
    const tool = new LocalAgentTool(service as any);

    const result = await tool.handle(
      "local_agent_take_screenshot",
      { mode: "display", displayId: "display-2" },
      "user-1",
    );

    expect(result).to.deep.equal({
      args: { mode: "display", displayId: "display-2" },
      userId: "user-1",
    });
  });
});
