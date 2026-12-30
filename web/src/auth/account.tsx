import { useState } from "react";
import { CircleUserRound, RefreshCw } from "lucide-react";
import { Link } from "@tanstack/react-router";
import type { useAuth } from "./useAuth";

export type Auth = ReturnType<typeof useAuth>;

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
