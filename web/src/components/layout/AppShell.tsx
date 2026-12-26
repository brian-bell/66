import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useMatch, useRouterState } from "@tanstack/react-router";
import {
  Activity, CalendarClock, CalendarDays, ChevronDown, Download, Ellipsis, LogOut, Menu, MessageCircle, PanelLeftClose, PanelLeftOpen,
  Settings, SquarePen,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { ConversationSummary } from "../../../../shared/contracts/chat.ts";
import { signOut } from "../../api/auth.ts";
import { conversationsQuery } from "../../api/chat.ts";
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
    <nav className={className} aria-label="Primary navigation">
      <Link to="/chat" onClick={onNavigate} activeProps={{ className: "active" }}>
        <MessageCircle /><span>Chat</span>
      </Link>
      <button disabled title="Routines unavailable"><CalendarClock /><span>Routines</span></button>
      <button disabled title="Activity unavailable"><Activity /><span>Activity</span></button>
    </nav>
  );
}

function ConversationLinks({ conversations, onNavigate }: { conversations: ConversationSummary[]; onNavigate?: () => void }) {
  return conversations.map(({ id, title, kind }) => (
    <Link key={id} to="/chat/$threadId" params={{ threadId: String(id) }} className="conversation-link"
      activeProps={{ className: "selected" }} onClick={onNavigate}>
      {kind === "briefing" ? <CalendarDays /> : <MessageCircle />}<span>{title}</span>
    </Link>
  ));
}

function NewChatLink({ dialog }: { dialog: string }) {
  return (
    <Link to="/chat/new" className="conversation-link" onClick={() => closeDialog(dialog)}>
      <SquarePen /> New chat
    </Link>
  );
}

export function AppShell() {
  const shell = useRef<HTMLDivElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const pathname = useRouterState({ select: ({ location }) => location.pathname });
  const { data } = useQuery(conversationsQuery);
  const conversations = data?.conversations ?? [];
  const selected = useMatch({ from: "/chat/$threadId", shouldThrow: false, select: (match) => match.loaderData });
  const inChat = /^\/chat(?:\/|$)/.test(pathname);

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
      <aside className="sidebar" aria-label="Sidebar">
        <div className="brand">
          <Link to="/chat" aria-label="66 home"><img src={blackAndGold.logo} alt="" /></Link>
          <button type="button" className="icon-button" aria-label="Collapse sidebar"
            onClick={() => {
              setCollapsed(true);
              requestAnimationFrame(() => document.getElementById("expand-sidebar")?.focus());
            }}>
            <PanelLeftClose />
          </button>
        </div>
        <Navigation className="side-nav" />
        <div className="recent">
          <h2>Recent</h2>
          <ConversationLinks conversations={conversations} />
        </div>
        <div className="account"><span className="avatar" aria-hidden="true">O</span>Owner</div>
      </aside>

      <div className="workspace">
        <header className="topbar bg-background">
          <button id="expand-sidebar" type="button" className="icon-button desktop-expand" aria-label="Expand sidebar"
            onClick={() => {
              setCollapsed(false);
              requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(".brand button")?.focus());
            }}>
            <PanelLeftOpen />
          </button>
          <button type="button" className="icon-button mobile-menu" aria-label="Open navigation"
            aria-haspopup="dialog" onClick={() => showDialog("navigation")}>
            <img src={blackAndGold.logo} alt="" /><Menu />
          </button>
          <h1><button type="button" className="title" aria-haspopup="dialog" onClick={() => showDialog("conversations")}>
            {inChat ? "Chat" : "66"} <ChevronDown />
          </button></h1>
          {inChat && selected && <span className="thread-title" title={selected.title}>{selected.title}</span>}
          {inChat && <div className="top-actions">
            <Link to="/chat/new" className="new-chat-action" aria-label="New chat">
              <SquarePen /><span>New chat</span>
            </Link>
            {selected && <button type="button" className="icon-button" aria-label="Conversation options"
              aria-haspopup="dialog" onClick={() => showDialog("chat-options")}>
              <Ellipsis />
            </button>}
          </div>}
        </header>

        <Outlet />
        <Navigation className="tabs bg-background" />
      </div>

      <Dialog id="navigation" title="Navigation" className="drawer">
        <Navigation className="side-nav" onNavigate={() => closeDialog("navigation")} />
        <div className="recent">
          <h2>Recent</h2>
          <NewChatLink dialog="navigation" />
          <ConversationLinks conversations={conversations} onNavigate={() => closeDialog("navigation")} />
        </div>
        <Link to="/settings/connections" className="conversation-link" onClick={() => closeDialog("navigation")}>
          <Settings /> Connections
        </Link>
        <div className="account"><span className="avatar" aria-hidden="true">O</span>Owner</div>
      </Dialog>
      <Dialog id="conversations" title="Conversations">
        <div className="conversation-group">
          <NewChatLink dialog="conversations" />
          <RunBriefing className="conversation-link" onStart={() => closeDialog("conversations")} />
        </div>
        {conversations.length > 0 && <div className="conversation-group">
          <h3>Recent</h3>
          <ConversationLinks conversations={conversations} onNavigate={() => closeDialog("conversations")} />
        </div>}
        <div className="conversation-group">
          <Link to="/settings/connections" className="conversation-link" onClick={() => closeDialog("conversations")}>
            <Settings /> Connections
          </Link>
          <button type="button" className="conversation-link" onClick={signOut}><LogOut /> Sign out</button>
        </div>
      </Dialog>
      {selected && <Dialog id="chat-options" title="Conversation options">
        <NewChatLink dialog="chat-options" />
        <RunBriefing className="conversation-link" onStart={() => closeDialog("chat-options")} />
        <DownloadChat key={selected.id} threadId={selected.id} className="conversation-link" onDownload={() => closeDialog("chat-options")}>
          <Download /> Export chat
        </DownloadChat>
      </Dialog>}
    </div>
  );
}
