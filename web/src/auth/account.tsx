import { useEffect, useRef, useState } from "react";
import { CircleUserRound, RefreshCw, SquareTerminal } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { ROLE_LABEL, type UserRole } from "./api";
import type { useAuth } from "./useAuth";

export type Auth = ReturnType<typeof useAuth>;

export function RoleBadge({ role }: { role: UserRole }) {
  const tone =
    role === "admin"
      ? "bg-black text-accent border-black"
      : role === "paid_user"
        ? "bg-accent text-black border-black"
        : "bg-inset text-black border-black";
  return (
    <span
      lang="en"
      className={"inline-flex items-center border-2 px-2 py-0.5 text-xs font-black tracking-tight " + tone}
    >
      {ROLE_LABEL[role] ?? "free user"}
    </span>
  );
}

export function ConsoleButton({ auth, active = false }: { auth: Auth; active?: boolean }) {
  const [tipOpen, setTipOpen] = useState(false);
  const closeTimer = useRef<number | null>(null);

  const clearTimer = () => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };
  const showTip = () => {
    clearTimer();
    setTipOpen(true);
  };
  const hideTipSoon = () => {
    clearTimer();
    closeTimer.current = window.setTimeout(() => setTipOpen(false), 90);
  };

  useEffect(() => () => clearTimer(), []);

  // WCAG 1.4.13: Dismiss hover/focus tooltip on Escape without moving focus.
  useEffect(() => {
    if (!tipOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopPropagation();
        setTipOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [tipOpen]);

  if (auth.user?.role !== "admin") return null;

  return (
    <span
      className="relative inline-flex"
      onPointerEnter={showTip}
      onPointerLeave={hideTipSoon}
    >
      <Link
        to="/"
        search={({ game, view, days, ...filters }) => ({ ...filters, view: "console" })}
        className={"key key-square" + (active ? " key-dark" : "")}
        aria-label="console"
        aria-current={active ? "page" : undefined}
        onFocus={showTip}
        onBlur={hideTipSoon}
      >
        <SquareTerminal size={19} aria-hidden="true" />
      </Link>
      {tipOpen && (
        <span
          aria-hidden="true"
          lang="en"
          onPointerEnter={showTip}
          onPointerLeave={hideTipSoon}
          className="console-tooltip"
        >
          console
        </span>
      )}
    </span>
  );
}

function Avatar({ src }: { src?: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return <CircleUserRound size={23} />;
  return (
    <img src={src} alt="" referrerPolicy="no-referrer" width="36" height="36"
      className="size-full rounded-full object-cover" onError={() => setFailed(true)} />
  );
}

export function Account({ auth }: { auth: Auth }) {
  const { login, loading, user, failed, retry } = auth;
  if (!login) return null;
  if (loading) return <span className="key key-square" aria-label="正在查询账号"><CircleUserRound size={19} /></span>;
  if (failed && !user) {
    return (
      <button type="button" className="key key-square" onClick={() => void retry()}
        title="账号暂时不可用，点击重试" aria-label="账号暂时不可用，点击重试">
        <RefreshCw size={18} />
      </button>
    );
  }
  if (!user) {
    return (
      <a href={login} aria-label="Google 登录" title="Google 登录" className="block size-10 shrink-0 rounded shadow-key">
        <img src="/google-sign-in.svg" width="40" height="40" alt="" />
      </a>
    );
  }
  return (
    <Link to="/" search={({ game, view, days, ...filters }) => ({ ...filters, view: "me" })}
      className="key key-square h-10 rounded-full p-0" aria-label="我的" title={user.name || user.email || "已登录"}>
      <Avatar key={user.avatar_url} src={user.avatar_url} />
    </Link>
  );
}
