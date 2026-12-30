import { useEffect, useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LoaderCircle, Star } from "lucide-react";
import { AccountChanged, favoriteIds, setFavorite } from "./api";
import type { Auth } from "./account";

export function useFavorites(auth: Auth) {
  const user = auth.user?.id;
  const client = useQueryClient();
  const queryKey = ["favorites", user];
  const list = useQuery({
    queryKey, enabled: !!user, queryFn: ({ signal }) => favoriteIds(user!, signal),
    gcTime: 0, retry: false,
  });
  const ids = useMemo(() => new Set(list.data), [list.data]);
  const change = useMutation({
    mutationFn: ({ id, save, owner }: { id: string; save: boolean; owner: string }) => setFavorite(owner, id, save),
    onSuccess: async (_, { owner, id, save }) => {
      const key = ["favorites", owner];
      await client.cancelQueries({ queryKey: key });
      client.setQueryData<string[]>(key, old => {
        if (!old) return;
        const rest = old.filter(item => item !== id);
        return save ? [id, ...rest] : rest;
      });
      await client.invalidateQueries({ queryKey: [...key, "games"] });
    },
  });
  const error = list.error ?? (change.variables?.owner === user ? change.error : null);
  const retry = auth.retry;
  useEffect(() => {
    if (error instanceof AccountChanged) void retry();
  }, [error, retry]);
  return { user, ids, list, change, login: auth.login, loading: auth.loading };
}

export type Favorites = ReturnType<typeof useFavorites>;

export function FavoriteButton({ favorites, id }: { favorites: Favorites; id: string }) {
  const { user, ids, list, login, change, loading } = favorites;
  if (!login) return null;
  const saved = ids.has(id);
  const busy = change.isPending && change.variables.id === id;
  const label = saved ? "已收藏" : "收藏";
  const style = "key key-square shadow-key";
  if (!user && !loading) {
    const url = new URL(login);
    url.pathname = "/api/me/favorites/" + id + "/login";
    return (
      <form method="post" action={url.href}>
        <button className={style} aria-label="收藏" title="收藏" type="submit"><Star size={18} /></button>
      </form>
    );
  }
  if (list.isError && !list.data) {
    return <button className="key min-h-11 px-3 shadow-key" onClick={() => void list.refetch()}>重试收藏</button>;
  }
  return (
    <button className={style} type="button" aria-pressed={saved} aria-label={label} title={label}
      disabled={loading || list.isPending || change.isPending}
      onClick={() => user && change.mutate({ owner: user, id, save: !saved })}>
      {busy ? <LoaderCircle size={18} className="animate-spin" /> :
        <Star size={18} className={saved ? "fill-accent text-accent" : ""} />}
    </button>
  );
}
