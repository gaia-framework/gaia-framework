import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { GaiaFrameworkClient } from "@gaia-framework/browser-sdk";
import { ServicesContext, type ServicesContextValue } from "../../../contexts/ServicesContext";
import { MemoryService } from "../../../services/MemoryService";
import { MemoryLearningSettings } from "./MemoryLearningSettings";

// Opt in only from the disposable loopback acceptance server. No mocked service or HTTP responses.
const endpoint = process.env.GAIA_MEMORY_FIXTURE_API;
it.skipIf(!endpoint)(
  "reviews and pins actual learned evidence through the web memory service",
  async () => {
    const url = new URL(endpoint!);
    expect(url.hostname).toBe("127.0.0.1");
    const token = process.env.GAIA_MEMORY_FIXTURE_TOKEN;
    expect(Boolean(token)).toBe(true);
    const client = new GaiaFrameworkClient({ endpoint: url.href, auth: { credential: { token: token! } } });
    const memoryService = new MemoryService(client);
    const original = (await memoryService.listLearned()).memories.find(
      (row) => row.kind === "procedural" && !row.supersededAt,
    )!;
    expect(original.verification).toBeTruthy();
    render(
      <ServicesContext.Provider
        value={{ memoryService, projectsService: client.projects } as ServicesContextValue}
      >
        <MemoryLearningSettings />
      </ServicesContext.Provider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Review learned memories" }));
    const verification = (await screen.findAllByText(original.verification))[0];
    const row = verification.closest("article");
    expect(row).toBeTruthy();
    const control = within(row as HTMLElement);
    expect(control.getAllByRole("link", { name: /Open source message/ })[0].getAttribute("href")).toBe(
      "/conversations/" + original.conversationId + "?messageId=" + original.messageId,
    );
    const action = original.pinned ? "Unpin" : "Pin";
    try {
      fireEvent.click(control.getByRole("button", { name: action }));
      await waitFor(async () =>
        expect((await memoryService.listLearned()).memories.find((r) => r.id === original.id)?.pinned).toBe(
          !original.pinned,
        ),
      );
      await screen.findAllByRole("button", { name: original.pinned ? "Pin" : "Unpin" });
    } finally {
      await memoryService.manageLearned(original.id, { pinned: original.pinned });
    }
  },
  15000,
);

it.skipIf(!endpoint)(
  "changes the Fresh default through the web settings and browser SDK",
  async () => {
    expect(new URL(endpoint!).hostname).toBe("127.0.0.1");
    const client = new GaiaFrameworkClient({
      endpoint: endpoint!,
      auth: { credential: { token: process.env.GAIA_MEMORY_FIXTURE_TOKEN! } },
    });
    const memoryService = new MemoryService(client);
    const initial = (await memoryService.getChatDefault()).fresh;
    const view = render(
      <ServicesContext.Provider
        value={{ memoryService, projectsService: client.projects } as ServicesContextValue}
      >
        <MemoryLearningSettings />
      </ServicesContext.Provider>,
    );
    try {
      const toggle = screen.getByLabelText("Start new chats Fresh by default");
      await waitFor(() => expect(toggle).toBeEnabled());
      fireEvent.click(toggle);
      await waitFor(async () => expect((await memoryService.getChatDefault()).fresh).toBe(!initial));
      const chat = await client.conversations.createConversation({
        title: "Fresh client fixture",
        model: "fixture-model",
      });
      expect(chat.fresh).toBe(!initial);
    } finally {
      view.unmount();
      await memoryService.setChatDefault(initial);
    }
  },
  15000,
);

it.skipIf(!endpoint || !process.env.GAIA_MEMORY_FIXTURE_PROJECT)(
  "organizes Personal and one project through the real settings screen",
  async () => {
    expect(new URL(endpoint!).hostname).toBe("127.0.0.1");
    const client = new GaiaFrameworkClient({
      endpoint: endpoint!,
      auth: { credential: { token: process.env.GAIA_MEMORY_FIXTURE_TOKEN! } },
    });
    const memoryService = new MemoryService(client);
    const project = (await client.projects.list()).find(
      (row) => row.id === process.env.GAIA_MEMORY_FIXTURE_PROJECT,
    );
    if (!project) throw new Error("The requested memory fixture project is missing.");
    const rendered = render(
      <ServicesContext.Provider
        value={{ memoryService, projectsService: client.projects } as ServicesContextValue}
      >
        <MemoryLearningSettings />
      </ServicesContext.Provider>,
    );
    try {
      const button = await screen.findByRole("button", { name: "Organize now" });
      await screen.findByRole("option", { name: project.name });
      for (const [id, name] of [
        ["", "Personal"],
        [project.id, project.name],
      ]) {
        fireEvent.change(screen.getByLabelText("Memory scope"), { target: { value: id } });
        fireEvent.click(button);
        await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(name + " ·"));
      }
    } finally {
      rendered.unmount();
    }
  },
  15000,
);
