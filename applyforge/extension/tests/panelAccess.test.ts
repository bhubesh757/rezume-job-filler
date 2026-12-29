import { describe, expect, it, vi } from "vitest";
import { openPanelOnClick } from "../src/background/panelAccess";

describe("toolbar click", () => {
  // Chrome grants activeTab only when the extension handles the click itself; letting the side panel
  // open on its own leaves the job page unreadable.
  it("handles the click itself and opens the panel in that window", () => {
    let onClick: ((tab: { windowId: number }) => void) | undefined;
    const open = vi.fn(async () => {});
    const setPanelBehavior = vi.fn(async () => {});
    openPanelOnClick({
      action: { onClicked: { addListener: (f: typeof onClick) => { onClick = f; } } },
      sidePanel: { open, setPanelBehavior },
    } as unknown as typeof chrome);
    expect(setPanelBehavior).toHaveBeenCalledWith({ openPanelOnActionClick: false });
    onClick?.({ windowId: 7 });
    expect(open).toHaveBeenCalledWith({ windowId: 7 });
  });
});
