import { Link, Outlet, useRouterState } from "@tanstack/react-router";
import { Activity, CalendarClock, ChevronDown, Download, Ellipsis, Menu, MessageCircle, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { exportUrl } from "../../api/chat.ts";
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

function ConversationLink({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <Link to="/chat" className="conversation-link" activeProps={{ className: "selected" }} onClick={onNavigate}>
      <MessageCircle /> Conversation
    </Link>
  );
}

export function AppShell() {
  const shell = useRef<HTMLDivElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const inChat = useRouterState({ select: ({ location }) => /^\/chat\/?$/.test(location.pathname) });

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
          <ConversationLink />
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
          {inChat && <div className="top-actions">
            <button type="button" className="icon-button" aria-label="Conversation options"
              aria-haspopup="dialog" onClick={() => showDialog("chat-options")}>
              <Ellipsis />
            </button>
          </div>}
        </header>

        <Outlet />
        <Navigation className="tabs bg-background" />
      </div>

      <Dialog id="navigation" title="Navigation" className="drawer">
        <Navigation className="side-nav" onNavigate={() => closeDialog("navigation")} />
        <div className="recent">
          <h2>Recent</h2>
          <ConversationLink onNavigate={() => closeDialog("navigation")} />
        </div>
        <div className="account"><span className="avatar" aria-hidden="true">O</span>Owner</div>
      </Dialog>
      <Dialog id="conversations" title="Conversations">
        <ConversationLink onNavigate={() => closeDialog("conversations")} />
      </Dialog>
      {inChat && <Dialog id="chat-options" title="Conversation options">
        <a className="conversation-link" href={exportUrl} download onClick={() => closeDialog("chat-options")}>
          <Download /> Export chat
        </a>
      </Dialog>}
    </div>
  );
}
