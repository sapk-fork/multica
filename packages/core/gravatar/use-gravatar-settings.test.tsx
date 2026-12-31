/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { Workspace } from "../types";
import { WorkspaceSlugProvider } from "../paths/hooks";
import { workspaceKeys } from "../workspace/queries";
import { useGravatarSettings, WORKSPACE_LIST_KEY } from "./use-gravatar-settings";

function workspace(slug: string, settings: Record<string, unknown>): Workspace {
  return { id: `id-${slug}`, slug, settings } as unknown as Workspace;
}

function render(slug: string | null, list?: Workspace[]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (list) qc.setQueryData(workspaceKeys.list(), list);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>
      <WorkspaceSlugProvider slug={slug}>{children}</WorkspaceSlugProvider>
    </QueryClientProvider>
  );
  return { qc, ...renderHook(() => useGravatarSettings(), { wrapper }) };
}

describe("useGravatarSettings", () => {
  afterEach(() => vi.restoreAllMocks());

  it("observes the same cache entry as workspaceListOptions", () => {
    expect(WORKSPACE_LIST_KEY).toEqual(workspaceKeys.list());
  });

  it("reads the opt-in from the current workspace in the cached list", () => {
    const { result } = render("acme", [
      workspace("other", {}),
      workspace("acme", { gravatar_enabled: true }),
    ]);
    expect(result.current.enabled).toBe(true);
  });

  it("is disabled when the current workspace has not opted in", () => {
    const { result } = render("other", [
      workspace("other", {}),
      workspace("acme", { gravatar_enabled: true }),
    ]);
    expect(result.current.enabled).toBe(false);
  });

  it("is disabled outside a workspace route", () => {
    const { result } = render(null, [workspace("acme", { gravatar_enabled: true })]);
    expect(result.current.enabled).toBe(false);
  });

  it("observes the list without fetching it", () => {
    const { qc, result } = render("acme");
    expect(result.current.enabled).toBe(false);
    expect(qc.getQueryState(workspaceKeys.list())?.fetchStatus ?? "idle").toBe("idle");
  });

  it("follows later writes to the cached list", () => {
    const { qc, result, rerender } = render("acme", [workspace("acme", {})]);
    expect(result.current.enabled).toBe(false);
    qc.setQueryData(workspaceKeys.list(), [workspace("acme", { gravatar_enabled: true })]);
    rerender();
    expect(result.current.enabled).toBe(true);
  });
});
