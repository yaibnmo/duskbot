import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { initialDesktopCapabilities } from "@/lib/desktop";
import type { SidebarDensity } from "@/lib/sidebar-preferences";
import { StoreProvider } from "@/state/store";

const fixture = vi.hoisted(() => ({
  density: "comfortable" as SidebarDensity,
}));

vi.mock("@/lib/sidebar-preferences", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/sidebar-preferences")>(),
  useSidebarDensity: () => fixture.density,
}));

vi.mock("./DesktopCapabilities", async (importOriginal) => ({
  ...await importOriginal<typeof import("./DesktopCapabilities")>(),
  useDesktopCapabilities: () => ({
    capabilities: { ...initialDesktopCapabilities(), windowChrome: "mac-inset" as const, windowFrame: false },
    ready: true,
  }),
}));

import { Sidebar } from "./Sidebar";

const render = () =>
  renderToStaticMarkup(createElement(StoreProvider, null, createElement(Sidebar, { open: true, onClose: () => {} })));

beforeEach(() => {
  fixture.density = "comfortable";
  vi.stubGlobal("window", { innerWidth: 1280, location: { protocol: "http:", search: "" } });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("single sidebar workflows drawer and collapse controls", () => {
  it("shows the collapse toggle and bottom Workflows drawer (not a top filter tab) in expanded mode", () => {
    fixture.density = "comfortable";
    const html = render();
    expect(html).toContain('data-sidebar-collapse-toggle=""');
    expect(html).toContain('aria-label="Rétracter la barre latérale"');
    expect(html).toContain('data-sidebar-workflows-drawer="closed"');
    expect(html).toContain('data-sidebar-workflows-toggle=""');
    expect(html).not.toContain("data-sidebar-workflows-tab");
  });

  it("shows the expand toggle and Workflows icon in collapsed rail mode", () => {
    fixture.density = "icons";
    const html = render();
    expect(html).toContain('data-sidebar-collapse-toggle=""');
    expect(html).toContain('aria-label="Déplier la barre latérale"');
    expect(html).toContain('data-sidebar-rail-workflows=""');
    expect(html).not.toContain("data-sidebar-workflows-drawer");
  });
});
