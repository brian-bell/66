import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Outlet, useMatch, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  Activity, Bookmark, CalendarClock, CalendarDays, ChevronDown, ChevronRight, Download, Ellipsis, EyeOff, LogOut, Menu, MessageCircle, PanelLeftClose, PanelLeftOpen,
  Settings, SlidersHorizontal, SquarePen, Telescope,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { ConversationSummary } from "../../../../shared/contracts/chat.ts";
import { signOut } from "../../api/auth.ts";
import { changeChatVisibility, ChatRequestError, conversationsQuery, hiddenChatsQuery } from "../../api/chat.ts";
import { RunBriefing } from "../../features/briefing/RunBriefing.tsx";
import { DownloadChat } from "../../features/chat/DownloadChat.tsx";
import { blackAndGold } from "../../themes/black-and-gold/theme.ts";
import { Dialog } from "../ui/Dialog.tsx";

function showDialog(id: string) {
  const dialog = document.getElementById(id);
  if (dialog instanceof HTMLDialogElement) dialog.showModal();
}

function closeDialog(id: string) {
  const dialog = document.getElementById(id);
  if (dialog instanceof HTMLDialogElement) dialog.close();
}

function Navigation({ className, onNavigate }: { className: string; onNavigate?: () => void }) {
  return (
    <nav className={className} aria-label={className === "side-nav" ? "Primary navigation" : "Tab navigation"}>
      <Link to="/chat" onClick={onNavigate} activeProps={{ className: "active" }}>
        <span className="nav-icon" aria-hidden="true"><MessageCircle /></span><span>Chat</span>
      </Link>
      <Link to="/routines" onClick={onNavigate} activeProps={{ className: "active" }}>
        <span className="nav-icon" aria-hidden="true"><CalendarClock /></span><span>Routines</span>
      </Link>
      <Link to="/activity" onClick={onNavigate} activeProps={{ className: "active" }}>
        <span className="nav-icon" aria-hidden="true"><Activity /></span><span>Activity</span>
      </Link>
    </nav>
  );
}

function ConversationLinks({ conversations, onNavigate }: { conversations: ConversationSummary[]; onNavigate?: () => void }) {
  return conversations.map(({ id, title, kind }) => (
    <Link key={id} to="/chat/$threadId" params={{ threadId: String(id) }} className={`conversation-link${kind === "skill" ? " skill-conversation" : ""}`}
      activeOptions={{ exact: true }} activeProps={{ className: "selected" }} onClick={onNavigate}>
      {kind === "briefing" ? <CalendarDays aria-hidden="true" /> : kind === "skill" ? <Telescope aria-hidden="true" />
        : <MessageCircle aria-hidden="true" />}<span title={title}>{title}</span>
    </Link>
  ));
}

function NewChatLink({ onNavigate, prominent = false }: { onNavigate?: () => void; prominent?: boolean }) {
  return (
    <Link to="/chat/new" className={prominent ? "conversation-link pane-new" : "conversation-link"} onClick={onNavigate}>
      <SquarePen /><span>New chat</span>
    </Link>
  );
}

function ConnectionsLink({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <Link to="/settings/connections" className="conversation-link" activeProps={{ className: "selected" }} onClick={onNavigate}>
      <Settings /><span>Connections</span>
    </Link>
  );
}

function NavigationPane({ onNavigate }: { onNavigate?: () => void }) {
  const { data, isError, refetch } = useQuery(conversationsQuery);
  const profileRoute = useMatch({ from: "/settings/profile", shouldThrow: false });
  const conversations = data?.conversations ?? [];
  return (
    <>
      <div className="pane-actions">
        <NewChatLink prominent onNavigate={onNavigate} />
        <Navigation className="side-nav" onNavigate={onNavigate} />
      </div>
      <nav className="recent" aria-label="Recent chats">
        <h2>Recent chats</h2>
        <div className="recent-list">
          <ConversationLinks conversations={conversations} onNavigate={onNavigate} />
          {conversations.length === 0 && (
            <div className="recent-message">
              <p role="status">{isError ? "Couldn’t load chats." : data ? "No recent chats yet." : "Loading chats…"}</p>
              {isError && <button type="button" onClick={() => void refetch()}>Try again</button>}
            </div>
          )}
        </div>
      </nav>
      <div className="pane-footer">
        <ConnectionsLink onNavigate={onNavigate} />
        <Link to="/settings" className={profileRoute ? "conversation-link selected" : "conversation-link"}
          activeOptions={{ exact: true }} aria-current={profileRoute ? "page" : undefined} onClick={onNavigate}>
          <SlidersHorizontal /><span>Settings</span>
        </Link>
      </div>
    </>
  );
}

function useChatVisibilityChange() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, title, hidden }: { id: number; title: string; hidden: boolean }) =>
      changeChatVisibility(id, { hidden, expectedTitle: title }),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: conversationsQuery.queryKey }),
        client.invalidateQueries({ queryKey: hiddenChatsQuery.queryKey }),
      ]);
    },
  });
}

function HiddenChats({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data, isError, refetch } = useQuery({ ...hiddenChatsQuery, enabled: open });
  const restore = useChatVisibilityChange();
  return <Dialog id="hidden-chats" title="Hidden chats" className="conversation-menu" onClose={() => {
    restore.reset();
    onClose();
  }}>
    {isError ? <div className="recent-message">
      <p role="status">Couldn’t load hidden chats.</p>
      <button type="button" onClick={() => void refetch()}>Try again</button>
    </div> : data?.conversations.length ? <ul className="hidden-chats-list">
      {data.conversations.map(({ id, title }) => <li key={id}>
        <span>{title}</span>
        <button type="button" className="composer-action" aria-label={`Bring back ${title}`} disabled={restore.isPending}
          onClick={() => restore.mutate({ id, title, hidden: false })}>Bring back</button>
      </li>)}
    </ul> : <div className="recent-message"><p role="status">{data ? "No hidden chats." : "Loading hidden chats…"}</p></div>}
    {restore.isError && <p role="alert">Couldn’t bring the chat back. Try again.</p>}
  </Dialog>;
}

export function AppShell() {
  const shell = useRef<HTMLDivElement>(null);
  const sidebarToggle = useRef<HTMLButtonElement>(null);
  const expandToggle = useRef<HTMLButtonElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [hiddenOpen, setHiddenOpen] = useState(false);
  const navigate = useNavigate();
  const hide = useChatVisibilityChange();
  const pathname = useRouterState({ select: ({ location }) => location.pathname });
  const { data } = useQuery(conversationsQuery);
  const conversations = data?.conversations ?? [];
  const selected = useMatch({ from: "/chat/$threadId", shouldThrow: false, select: (match) => match.loaderData });
  const inChat = /^\/chat(?:\/|$)/.test(pathname);
  const title = inChat ? "Chat" : "66";
  const context = inChat ? selected?.title ?? (pathname === "/chat/new" ? "New chat" : undefined)
    : pathname === "/settings/connections" ? "Connections" : undefined;

  useLayoutEffect(() => {
    const mobile = matchMedia("(max-width: 47.5rem)");
    const closeDrawerOnDesktop = () => {
      if (!mobile.matches) closeDialog("navigation");
    };
    mobile.addEventListener("change", closeDrawerOnDesktop);
    return () => mobile.removeEventListener("change", closeDrawerOnDesktop);
  }, []);

  useLayoutEffect(() => {
    const element = shell.current;
    const viewport = window.visualViewport;
    if (!element || !viewport) return;
    const resize = () => {
      if (viewport.scale === 1 && matchMedia("(pointer: coarse)").matches) {
        element.style.setProperty("--viewport-height", `${viewport.height}px`);
      } else {
        element.style.removeProperty("--viewport-height");
      }
    };
    resize();
    viewport.addEventListener("resize", resize);
    return () => viewport.removeEventListener("resize", resize);
  }, []);

  return (
    <div ref={shell} className={collapsed ? "app-shell sidebar-collapsed" : "app-shell"}>
      <a className="skip-link" href="#main">Skip to content</a>
      <aside id="sidebar" className="sidebar" aria-label="Sidebar">
        <div className="brand">
          <Link to="/chat" className="brand-mark" aria-label="66 home"><img src={blackAndGold.logo} alt="" /></Link>
          <button ref={sidebarToggle} type="button" className="icon-button pane-toggle" aria-label="Collapse sidebar"
            aria-controls="sidebar" aria-expanded="true" title="Collapse sidebar"
            onClick={() => {
              setCollapsed(true);
              requestAnimationFrame(() => expandToggle.current?.focus());
            }}>
            <PanelLeftClose />
          </button>
        </div>
        <NavigationPane />
      </aside>

      <div className="workspace">
        <header className="topbar">
          <button ref={expandToggle} type="button" className="icon-button desktop-expand" aria-label="Expand sidebar"
            aria-controls="sidebar" aria-expanded="false" title="Expand sidebar"
            onClick={() => {
              setCollapsed(false);
              requestAnimationFrame(() => sidebarToggle.current?.focus());
            }}>
            <PanelLeftOpen />
          </button>
          <button type="button" className="icon-button mobile-menu" aria-label="Open navigation"
            aria-haspopup="dialog" aria-controls="navigation" onClick={() => showDialog("navigation")}>
            <img src={blackAndGold.logo} alt="" /><Menu />
          </button>
          <div className="topbar-heading">
            <h1>
              <button type="button" className="title" aria-label={title} aria-describedby={context ? "header-context" : undefined}
                aria-haspopup="dialog" aria-controls="conversations" onClick={() => showDialog("conversations")}>
                <span className="title-label">{title}<ChevronDown /></span>
                {context && <span className="title-context" aria-hidden="true">{context}</span>}
              </button>
            </h1>
            {context && <div className="topbar-context">
              <ChevronRight aria-hidden="true" />
              <span id="header-context" title={context}>{context}</span>
            </div>}
          </div>
          {inChat && <div className="top-actions">
            <Link to="/chat/new" className="new-chat-action" aria-label="New chat">
              <SquarePen /><span>New chat</span>
            </Link>
            {selected && <button type="button" className="icon-button top-options" aria-label="Conversation options"
              aria-haspopup="dialog" aria-controls="chat-options" onClick={() => showDialog("chat-options")}>
              <Ellipsis />
            </button>}
          </div>}
        </header>

        <Outlet />
        <Navigation className="tabs bg-background" />
      </div>

      <Dialog id="navigation" title="Navigation" className="drawer">
        <NavigationPane onNavigate={() => closeDialog("navigation")} />
      </Dialog>
      <Dialog id="conversations" title="Conversations" className="conversation-menu">
        <div className="conversation-group">
          <NewChatLink onNavigate={() => closeDialog("conversations")} />
          <RunBriefing key={selected?.routineId} routineId={selected?.routineId} className="conversation-link" onStart={() => closeDialog("conversations")} />
        </div>
        {conversations.length > 0 && <div className="conversation-group">
          <h3>Recent chats</h3>
          <ConversationLinks conversations={conversations} onNavigate={() => closeDialog("conversations")} />
        </div>}
        <div className="conversation-group">
          <button type="button" className="conversation-link" aria-haspopup="dialog" aria-controls="hidden-chats"
            onClick={() => { closeDialog("conversations"); setHiddenOpen(true); showDialog("hidden-chats"); }}><EyeOff /> Hidden chats</button>
          <ConnectionsLink onNavigate={() => closeDialog("conversations")} />
          <button type="button" className="conversation-link" onClick={signOut}><LogOut /> Sign out</button>
        </div>
      </Dialog>
      <HiddenChats open={hiddenOpen} onClose={() => {
        setHiddenOpen(false);
        showDialog("conversations");
      }} />
      {selected && <Dialog id="chat-options" title="Conversation options" className="conversation-menu" onClose={() => hide.reset()}>
        <NewChatLink onNavigate={() => closeDialog("chat-options")} />
        <RunBriefing key={selected?.routineId} routineId={selected?.routineId} className="conversation-link" onStart={() => closeDialog("chat-options")} />
        <Link to="/settings/profile" hash="memory-title" className="conversation-link" onClick={() => closeDialog("chat-options")}>
          <Bookmark /> Saved memories
        </Link>
        <DownloadChat key={selected.id} threadId={selected.id} className="conversation-link" onDownload={() => closeDialog("chat-options")}>
          <Download /> Export chat
        </DownloadChat>
        <DownloadChat key={`archive-${selected.id}`} archive threadId={selected.id} className="conversation-link"
          onDownload={() => closeDialog("chat-options")}>
          <Download /> Download raw archive
        </DownloadChat>
        {selected.canHide && !selected.hidden && <button type="button" className="conversation-link" disabled={hide.isPending}
          onClick={() => hide.mutate({ id: selected.id, title: selected.title, hidden: true }, {
            onSuccess: () => {
              closeDialog("chat-options");
              void navigate({ to: "/chat", replace: true });
            },
          })}><EyeOff /> Hide chat</button>}
        {hide.isError && <p role="alert">{hide.error instanceof ChatRequestError && hide.error.status === 409
          ? hide.error.message : "Couldn’t hide the chat. Try again."}</p>}
      </Dialog>}
    </div>
  );
}
