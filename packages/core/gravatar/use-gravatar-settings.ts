import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useWorkspaceSlug } from "../paths/hooks";
import type { Workspace } from "../types";
import { deriveGravatarSettings, type GravatarSettings } from "./settings";

// `workspaceKeys.list()`, spelled out: every member avatar reads this hook, and
// view suites mock `workspace/queries` and the `paths` barrel down to the few
// members they render. The test pins it to the real key.
export const WORKSPACE_LIST_KEY = ["workspaces", "list"] as const;

/**
 * The current workspace's Gravatar opt-in. Observes the cached workspace list
 * without fetching it: the workspace shell already owns that query.
 */
export function useGravatarSettings(): GravatarSettings {
  const slug = useWorkspaceSlug();
  const { data: enabled = false } = useQuery({
    queryKey: WORKSPACE_LIST_KEY,
    enabled: false,
    select: (list: Workspace[]) =>
      deriveGravatarSettings(slug ? list.find((w) => w.slug === slug) : null).enabled,
  });
  return useMemo(() => ({ enabled }), [enabled]);
}
