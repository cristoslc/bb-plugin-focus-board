// Shared fake-host scaffolding for the link-RPC test suites: a
// createFakePluginHost host with an in-memory metadata namespace stubbing
// the threads.* SDK methods, plus a links reader for assertions.
import type { JsonValue } from "@get-bb/plugin-sdk";
import type { FakePluginHost } from "@get-bb/plugin-sdk/testing";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "../../server";
import { LINK_METADATA_KEY, parseLinkedIssues } from "../../lib/link-metadata";

export type LinkTestHost = {
  host: FakePluginHost;
  harness: FakePluginHost["harness"];
  meta: Map<string, JsonValue>;
  callRpc: (method: string, input?: unknown) => Promise<unknown>;
};

export async function setup(opts: {
  threads?: string[];
  /** gitRemoteUrl the stubbed projects.get returns (null = no remote). */
  projectRemote?: string | null;
  /**
   * nonDeletedChildCount the stubbed threads.childSummary answers with. The
   * link tool asks it whether the calling thread dispatches children, so a
   * suite that leaves this at 0 models a childless (redwork) thread.
   */
  childCount?: number;
} = {}): Promise<LinkTestHost> {
  const meta = new Map<string, JsonValue>();
  const remote = "projectRemote" in opts ? opts.projectRemote : "https://github.com/a/b.git";
  const host: FakePluginHost = createFakePluginHost({
    pluginId: "focus-board",
    sdk: {
      projects: {
        get: async (_args: { projectId: string }) => ({
          id: "project-test",
          name: "Test project",
          gitRemoteUrl: remote,
        }),
      },
      threads: {
        list: async () => (opts.threads ?? []).map((id) => ({ id })),
        childSummary: async (_args: { threadId: string }) => ({
          nonDeletedChildCount: opts.childCount ?? 0,
          unarchivedDescendantCount: opts.childCount ?? 0,
        }),
        get: async (args: { threadId: string }) => ({
          id: args.threadId,
          projectId: "project-test",
        }),
        getPluginMetadata: async (args: { threadId: string }) =>
          meta.get(args.threadId) ?? {},
        updatePluginMetadata: async (args: {
          threadId: string;
          set?: Record<string, JsonValue>;
          remove?: string[];
        }) => {
          const current = (meta.get(args.threadId) ?? {}) as Record<string, JsonValue>;
          const next = { ...current };
          if (args.set) Object.assign(next, args.set);
          for (const key of args.remove ?? []) delete next[key];
          meta.set(args.threadId, next as JsonValue);
          return next;
        },
      },
    },
  });
  await plugin(host.bb);
  return {
    host,
    harness: host.harness,
    meta,
    callRpc: (method: string, input?: unknown) =>
      host.harness.callRpc(method, input) as Promise<unknown>,
  };
}

export function linksOf(
  meta: Map<string, JsonValue>,
  threadId: string,
): ThreadLinkLike[] | undefined {
  const namespace = meta.get(threadId) as Record<string, JsonValue> | undefined;
  return parseLinkedIssues(namespace?.[LINK_METADATA_KEY] ?? undefined) ?? undefined;
}

export type ThreadLinkLike = {
  repo: string;
  issue: number;
  kind: "issue" | "pull";
  href: string;
  createdAt: string;
  source: "agent" | "operator" | "auto";
};