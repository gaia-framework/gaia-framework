import { MemoryRouter } from "react-router-dom";
import type { ReactElement } from "react";
import { render as renderView, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SettingsModal from "./SettingsModal";
import {
  buildSettingsHash,
  getSettingsTabFromHash,
  SETTINGS_TAB_KEYS,
} from "./settingsRoute";

const render = (element: ReactElement) => renderView(element, { wrapper: MemoryRouter });

const scrollIntoView = vi.fn();
const generalSuspense = vi.hoisted(() => {
  let resolve: (() => void) | undefined;
  const promise = new Promise<void>(complete => {
    resolve = complete;
  });
  return {
    promise,
    resolve: () => resolve?.(),
    state: { suspended: false },
  };
});

vi.mock("../../../hooks/useTheme", () => ({
  useTheme: () => ({ theme: "light" }),
}));

vi.mock("../../../hooks/useServices", () => ({
  useServices: () => ({ authService: { logout: vi.fn() } }),
}));

vi.mock("../../../hooks", () => ({
  useAuth: () => ({ useCookies: false, logout: vi.fn() }),
}));

vi.mock("./ProfileSettings", () => ({ default: () => <div /> }));
vi.mock("./GeneralSettings", () => ({
  default: () => {
    if (generalSuspense.state.suspended) {
      throw generalSuspense.promise;
    }
    return <div>General settings panel</div>;
  },
}));
vi.mock("./NotificationsSettings", () => ({ default: () => <div /> }));
vi.mock("./PersonalizationSettings", () => ({ default: () => <div /> }));
vi.mock("./MemorySettings", () => ({ default: () => <div>Memory settings panel</div> }));
vi.mock("./SpeechSettings", () => ({ default: () => <div /> }));
vi.mock("./ToolSettings", () => ({ default: () => <div /> }));
vi.mock("./ConnectedDevicesSettings", () => ({ default: () => <div /> }));
vi.mock("./linkedAccounts/LinkedAccountsSettings", () => ({ default: () => <div /> }));
vi.mock("./ApiKeySettings", () => ({ default: () => <div /> }));
vi.mock("./AccountSettings", () => ({ default: () => <div /> }));

describe("SettingsModal navigation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    generalSuspense.state.suspended = false;
    Element.prototype.scrollIntoView = scrollIntoView;
  });

  it("names the dialog using its active settings section", async () => {
    const view = render(<SettingsModal show activeKey="general" onSelect={vi.fn()} handleClose={vi.fn()} />);

    expect(await screen.findByRole("dialog", { name: "Settings General" })).toBeVisible();

    view.rerender(<SettingsModal show activeKey="memory" onSelect={vi.fn()} handleClose={vi.fn()} />);

    expect(await screen.findByRole("dialog", { name: "Settings Memory" })).toBeVisible();
    await screen.findByText("Memory settings panel");
  });

  it("keeps the active tab usable while a previously visited tab is still suspended", async () => {
    generalSuspense.state.suspended = true;
    const view = render(
      <SettingsModal
        show
        activeKey="general"
        onSelect={vi.fn()}
        handleClose={vi.fn()}
      />,
    );

    expect(screen.getByText("Loading settings…")).toBeVisible();

    view.rerender(
      <SettingsModal
        show
        activeKey="memory"
        onSelect={vi.fn()}
        handleClose={vi.fn()}
      />,
    );

    expect(await screen.findByText("Memory settings panel")).toBeVisible();

    generalSuspense.state.suspended = false;
    generalSuspense.resolve();
  });

  it("keeps every settings tab in one navigation container", () => {
    render(
      <SettingsModal
        show
        activeKey="memory"
        onSelect={vi.fn()}
        handleClose={vi.fn()}
      />,
    );

    const navigation = screen.getByRole("tablist", { name: "Settings sections" });

    expect(within(navigation).getAllByRole("tab")).toHaveLength(SETTINGS_TAB_KEYS.filter(key => key !== "integrations").length);
    expect(screen.getByRole("link", { name: "Open Integrations page" })).toHaveAttribute("href", "/integrations");
    expect(within(navigation).getByRole("tab", { name: "Account" })).toBeInTheDocument();
  });

  it("filters the authoritative navigation by labels and keywords without hiding the active pane", async () => {
    const user = userEvent.setup();
    render(
      <SettingsModal
        show
        activeKey="memory"
        onSelect={vi.fn()}
        handleClose={vi.fn()}
      />,
    );

    const search = screen.getByRole("searchbox", { name: "Search settings" });

    await user.type(search, "browser");

    const navigation = screen.getByRole("tablist", { name: "Settings sections" });

    expect(within(navigation).getAllByRole("tab")).toHaveLength(1);
    expect(within(navigation).getByRole("tab", { name: "Account Access" })).toBeInTheDocument();
    expect(screen.getByText("Memory settings panel")).toBeVisible();
  });

  it("shows a no-results state and clears the search", async () => {
    const user = userEvent.setup();
    render(
      <SettingsModal
        show
        activeKey="profile"
        onSelect={vi.fn()}
        handleClose={vi.fn()}
      />,
    );

    await user.type(screen.getByRole("searchbox", { name: "Search settings" }), "not-a-setting");

    expect(screen.getByRole("status")).toHaveTextContent("No settings found.");
    expect(within(screen.getByRole("tablist", { name: "Settings sections" })).queryAllByRole("tab")).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Clear search" }));

    expect(screen.getByRole("searchbox", { name: "Search settings" })).toHaveValue("");
    expect(within(screen.getByRole("tablist", { name: "Settings sections" })).getAllByRole("tab"))
      .toHaveLength(SETTINGS_TAB_KEYS.filter(key => key !== "integrations").length);
  });

  it("resets the content scroll on tab changes but preserves it while filtering navigation", async () => {
    const user = userEvent.setup();
    const view = render(<SettingsModal show activeKey="general" onSelect={vi.fn()} handleClose={vi.fn()} />);
    const panel = await screen.findByText("General settings panel");
    const content = panel.closest(".settings-content")!;
    content.scrollTop = 210;

    await user.type(screen.getByRole("searchbox", { name: "Search settings" }), "memory");
    expect(content.scrollTop).toBe(210);

    view.rerender(<SettingsModal show activeKey="memory" onSelect={vi.fn()} handleClose={vi.fn()} />);
    await screen.findByText("Memory settings panel");
    expect(content.scrollTop).toBe(0);
  });

  it("scrolls a deeply linked active tab into the visible navigation area", () => {
    const { rerender } = render(
      <SettingsModal
        show
        activeKey="account"
        onSelect={vi.fn()}
        handleClose={vi.fn()}
      />,
    );

    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest", inline: "nearest" });

    rerender(
      <SettingsModal
        show
        activeKey="memory"
        onSelect={vi.fn()}
        handleClose={vi.fn()}
      />,
    );

    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new Event('resize'));
    expect(scrollIntoView).toHaveBeenCalledTimes(3);
  });
});

describe("settings route compatibility", () => {
  it("round-trips every settings key through its existing hash", () => {
    expect(SETTINGS_TAB_KEYS).toHaveLength(14);
    expect(SETTINGS_TAB_KEYS).toContain("companion");
    expect(SETTINGS_TAB_KEYS).toContain("identity");

    SETTINGS_TAB_KEYS.forEach(tabKey => {
      expect(getSettingsTabFromHash(buildSettingsHash(tabKey))).toBe(tabKey);
    });
  });
});
