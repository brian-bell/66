import { useQuery } from "@tanstack/react-query";
import {
  createRootRoute, createRoute, createRouter, lazyRouteComponent, Link, Navigate, notFound, redirect,
} from "@tanstack/react-router";
import { parseConversationId, requestIdPattern } from "../../../shared/contracts/chat.ts";
import { ChatRequestError, conversationsQuery, getConversation, lastOpenedThread } from "../api/chat.ts";
import { AppShell } from "../components/layout/AppShell.tsx";

function ResumeChat() {
  const { data, isError, refetch } = useQuery(conversationsQuery);
  if (data) {
    const last = lastOpenedThread();
    const id = data.conversations.find((conversation) => String(conversation.id) === last)?.id ?? data.rootId;
    return <Navigate to="/chat/$threadId" params={{ threadId: String(id) }} replace />;
  }
  return (
    <main id="main" className="chat-scroll" tabIndex={-1}>
      <div className="chat-content">
        <p role="status">{isError ? "Couldn’t load conversations." : "Loading conversations…"}</p>
        {isError && <button type="button" onClick={() => void refetch()}>Try again</button>}
      </div>
    </main>
  );
}

const root = createRootRoute({
  component: AppShell,
  notFoundComponent: () => (
    <main id="main" className="chat-scroll" tabIndex={-1}>
      <div className="chat-content">
        <h2>Page unavailable</h2>
        <Link to="/chat">Return to chat</Link>
      </div>
    </main>
  ),
});

const index = createRoute({
  getParentRoute: () => root,
  path: "/",
  beforeLoad: () => { throw redirect({ to: "/chat", replace: true }); },
});

const chat = createRoute({
  getParentRoute: () => root,
  path: "/chat",
  component: ResumeChat,
});

const newChat = createRoute({
  getParentRoute: () => root,
  path: "/chat/new",
  validateSearch: (search: Record<string, unknown>): { mode?: "temporary"; project?: string } => {
    if (search.mode === "temporary") return { mode: "temporary" };
    return typeof search.project === "string" && new RegExp(requestIdPattern).test(search.project) ? { project: search.project } : {};
  },
  component: lazyRouteComponent(() => import("../features/chat/Chat.tsx"), "NewChat"),
});

const thread = createRoute({
  getParentRoute: () => root,
  path: "/chat/$threadId",
  validateSearch: (search: Record<string, unknown>): { briefing?: string; entry?: number } => ({
    briefing: typeof search.briefing === "string" && new RegExp(requestIdPattern).test(search.briefing) ? search.briefing : undefined,
    entry: parseConversationId(String(search.entry ?? "")),
  }),
  loader: async ({ params, abortController }) => {
    const id = parseConversationId(params.threadId);
    if (id === undefined) throw notFound();
    try {
      return await getConversation(id, abortController.signal);
    } catch (error) {
      if (error instanceof ChatRequestError && error.status === 404) throw notFound();
      throw error;
    }
  },
  component: lazyRouteComponent(() => import("../features/chat/Chat.tsx"), "CurrentChat"),
});

const settings = createRoute({
  getParentRoute: () => root,
  path: "/settings",
  beforeLoad: () => { throw redirect({ to: "/settings/profile", replace: true }); },
});

const profile = createRoute({
  getParentRoute: () => root,
  path: "/settings/profile",
  component: lazyRouteComponent(() => import("../features/settings/OwnerProfile.tsx"), "OwnerProfile"),
});

const connections = createRoute({
  getParentRoute: () => root,
  path: "/settings/connections",
  component: lazyRouteComponent(() => import("../features/settings/Connections.tsx"), "Connections"),
});

const activity = createRoute({
  getParentRoute: () => root,
  path: "/activity",
  component: lazyRouteComponent(() => import("../features/activity/Activity.tsx"), "Activity"),
});

const routines = createRoute({
  getParentRoute: () => root,
  path: "/routines",
  component: lazyRouteComponent(() => import("../features/routines/Routines.tsx"), "Routines"),
});

const routine = createRoute({
  getParentRoute: () => root,
  path: "/routines/$routineId",
  component: lazyRouteComponent(() => import("../features/routines/Routines.tsx"), "RoutineDetail"),
});

const watch = createRoute({
  getParentRoute: () => root,
  path: "/watches/$watchId",
  component: lazyRouteComponent(() => import("../features/watches/WatchDetails.tsx"), "WatchDetail"),
});

const routeTree = root.addChildren([index, chat, newChat, thread, settings, profile, connections, activity, routines, routine, watch]);
export const createAppRouter = () => createRouter({ routeTree });

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
