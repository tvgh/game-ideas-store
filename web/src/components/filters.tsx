import * as Dialog from "@radix-ui/react-dialog";
import { CodeXml, Gamepad2, SlidersHorizontal, X } from "lucide-react";
import { LANG_LABEL, named, PLATFORM_LABEL } from "../lib/ideas";
import type { Filters, Group, Page } from "../lib/filters";

type FilterProps = {
  filters: Filters;
  facets: Page["facets"];
  update: (next: Filters) => void;
};

const groups = [
  ["model", "模型"],
  ["tool", "工具"],
  ["platform", "平台"],
  ["lang", "原帖语言"],
] as const;

function label(group: Group, text: string) {
  if (group === "lang") return named(LANG_LABEL, text);
  if (group === "platform") return named(PLATFORM_LABEL, text);
  return text;
}

function toggle(filters: Filters, group: Group, key: string) {
  const values = new Set(filters[group]);
  if (values.has(key)) values.delete(key);
  else values.add(key);
  return { ...filters, [group]: values.size ? [...values] : undefined };
}

function facetCount(filters: Filters) {
  return groups.reduce((sum, [key]) => sum + (filters[key]?.length ?? 0), 0);
}

export function hasFilters(filters: Filters) {
  return Boolean(facetCount(filters) || filters.playable || filters.repo);
}

function AccessFilters({ filters, update }: Omit<FilterProps, "facets">) {
  return (
    <>
      <button
        type="button"
        className="key key-small"
        aria-pressed={!!filters.playable}
        onClick={() => update({ ...filters, playable: filters.playable ? undefined : 1 })}
      >
        <Gamepad2 size={17} className="max-sm:hidden" /> 可试玩
      </button>
      <button
        type="button"
        className="key key-small"
        aria-pressed={!!filters.repo}
        onClick={() => update({ ...filters, repo: filters.repo ? undefined : 1 })}
      >
        <CodeXml size={17} className="max-sm:hidden" /> 有源码
      </button>
    </>
  );
}

export function QuickFilters(props: FilterProps) {
  const { filters, update } = props;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        className="key key-small"
        aria-pressed={!hasFilters(filters)}
        onClick={() => update({ q: filters.q, sort: filters.sort })}
      >
        全部
      </button>
      <AccessFilters {...props} />
      <FilterButton {...props} more />
    </div>
  );
}

export function FilterButton({ filters, facets, update, more }: FilterProps & { more?: boolean }) {
  const count = facetCount(filters) + (more ? 0 : Number(!!filters.playable) + Number(!!filters.repo));
  return (
    <Dialog.Root>
      <Dialog.Trigger
        type="button"
        className={more ? "key key-small relative" : "key relative max-sm:px-2 max-sm:text-xs"}
      >
        <SlidersHorizontal size={16} className={more ? "max-[23rem]:hidden" : ""} />
        {more ? "更多筛选" : "筛选"}
        {count > 0 && (
          <span className="bg-accent px-1 text-xs max-sm:absolute max-sm:-top-3 max-sm:-right-2 max-sm:border-2">
            {count}
          </span>
        )}
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <Dialog.Content className="modal">
          <div className="sticky top-0 z-10 flex items-center justify-between border-b-4 bg-accent px-4 py-3 sm:px-6">
            <Dialog.Title className="text-xl font-black">筛选游戏</Dialog.Title>
            <Dialog.Close className="key key-square" aria-label="关闭筛选">
              <X size={20} />
            </Dialog.Close>
          </div>
          <div className="space-y-5 p-4 sm:p-6">
            <Dialog.Description className="text-sm text-muted">
              同一组可多选，满足其中任意一项即可。不同组的条件需要同时满足。
            </Dialog.Description>
            <div className="flex flex-wrap gap-2">
              <AccessFilters filters={filters} update={update} />
            </div>
            {groups.map(([name, title]) => {
              const items = facets?.filter((item) => item.kind === name);
              if (!items?.length) return null;
              return (
                <fieldset key={name}>
                  <legend className="mb-2 font-extrabold">{title}</legend>
                  <div className="flex flex-wrap gap-2.5">
                    {items.map((item) => (
                      <button
                        key={item.key}
                        className="key key-small"
                        aria-pressed={filters[name]?.includes(item.key) ?? false}
                        onClick={() => update(toggle(filters, name, item.key))}
                      >
                        {label(name, item.label)}
                        <span className="text-xs tabular-nums opacity-75">{item.count}</span>
                      </button>
                    ))}
                  </div>
                </fieldset>
              );
            })}
          </div>
          <div className="sticky bottom-0 flex justify-between gap-4 border-t-2 bg-white p-4 sm:px-6">
            <button className="key" onClick={() => update({ q: filters.q, sort: filters.sort })}>
              重置筛选
            </button>
            <Dialog.Close className="key key-dark px-8">完成</Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function SelectedFilters({ filters, facets, update }: FilterProps) {
  const active = groups.flatMap(([group, title]) =>
    (filters[group] ?? []).map((key) => {
      const facet = facets?.find((item) => item.kind === group && item.key === key);
      return {
        name: title + " · " + label(group, facet?.label ?? key),
        next: toggle(filters, group, key),
      };
    }),
  );
  if (filters.q) active.unshift({ name: "“" + filters.q + "”", next: { ...filters, q: undefined } });
  if (filters.playable) active.push({ name: "可试玩", next: { ...filters, playable: undefined } });
  if (filters.repo) active.push({ name: "有源码", next: { ...filters, repo: undefined } });
  if (!active.length) return null;
  return (
    <div className="mt-4 flex flex-wrap items-center gap-2">
      {active.map(({ name, next }) => (
        <button key={name} className="key key-small bg-accent" onClick={() => update(next)}>
          <span className="truncate">{name}</span>
          <X size={14} className="shrink-0" />
        </button>
      ))}
      <button
        className="px-2 py-1 text-sm font-bold underline"
        onClick={() => update({ sort: filters.sort })}
      >
        清除全部
      </button>
    </div>
  );
}
