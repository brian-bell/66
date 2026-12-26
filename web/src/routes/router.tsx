import { createRootRoute, createRoute, createRouter, lazyRouteComponent, Link, redirect } from "@tanstack/react-router";
import { AppShell } from "../components/layout/AppShell.tsx";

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
  component: lazyRouteComponent(() => import("../features/chat/Chat.tsx"), "Chat"),
});

export const router = createRouter({ routeTree: root.addChildren([index, chat]) });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
