import { useCallback, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Capacitor } from "@capacitor/core";
import { authOrigin, getSession, loginLink, logout, type readAuthResult, type Session } from "./api";

const bridge = (window as Window & { Capacitor?: typeof Capacitor }).Capacitor;
const native = import.meta.env.MODE === "mobile" || !!bridge?.isNativePlatform?.();
const target = authOrigin(native, location.origin);
export const sameOrigin = target === location.origin;
const queryKey = ["auth", "me"];
const anonymous: Session = { user: null, expires_at: null };

export function useAuth(result: ReturnType<typeof readAuthResult>) {
  const client = useQueryClient();
  const [mounted, setMounted] = useState(false);
  const [notice, setNotice] = useState(() => {
    if (result === "#auth=cancelled") return "授权未完成";
    if (result === "#auth=failed") return "登录失败，请重试";
    return result === "#auth=ok" ? null : "";
  });
  useEffect(() => setMounted(true), []);
  const session = useQuery({
    queryKey, queryFn: ({ signal }) => getSession(signal),
    enabled: mounted && sameOrigin, retry: false,
  });
  const clear = useCallback(async () => {
    setNotice("");
    await client.cancelQueries({ queryKey });
    client.setQueryData(queryKey, anonymous);
  }, [client]);
  const signOut = useMutation({ mutationFn: logout, onSuccess: clear });

  useEffect(() => {
    // Only a success redirect needs to wait for the initial session check.
    if (notice === null && !session.isPending) {
      setNotice(session.isError ? "暂时无法确认登录状态" : session.data?.user ? "已登录" : "登录失败，请重试");
    }
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 5000);
    return () => clearTimeout(timer);
  }, [notice, session.isPending, session.isError, session.data]);

  const expires = session.data?.expires_at;
  useEffect(() => {
    if (!expires) return;
    // A 30-day timeout overflows the browser timer. Recheck the clock in shorter steps.
    let timer: number;
    const check = () => {
      const delay = expires - Date.now();
      if (delay <= 0) void clear();
      else timer = window.setTimeout(check, Math.min(delay, 86400000));
    };
    check();
    return () => clearTimeout(timer);
  }, [expires, clear]);

  return {
    notice,
    dismiss: () => setNotice(""),
    login: target && loginLink(target, location.search),
    loading: sameOrigin && session.isPending,
    user: session.data?.user,
    failed: session.isError,
    retry: session.refetch,
    signOut,
  };
}
