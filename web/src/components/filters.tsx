import { useId } from "react";
import { ChevronDown, X } from "lucide-react";
import { named, PLATFORM_LABEL } from "../lib/ideas";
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
] as const;

function label(group: Group, text: string) {
  if (group === "platform") return named(PLATFORM_LABEL, text);
  return text;
}

function toggle(filters: Filters, group: Group, key: string) {
  const values = new Set(filters[group]);
  if (values.has(key)) values.delete(key);
  else values.add(key);
  return { ...filters, [group]: values.size ? [...values] : undefined };
}

export function hasFilters(filters: Filters) {
  return Boolean(filters.playable || filters.repo || groups.some(([name]) => filters[name]?.length));
}

export function FilterBar({ filters, facets, update }: FilterProps) {
  const id = useId();
  const resources = [
    ["playable", "可试玩", !!filters.playable],
    ["repo", "有源码", !!filters.repo],
  ] as const;
  const resourceCount = resources.filter(([, , selected]) => selected).length;
  const resourceMenu = id + "resource";
  return (
    <div
      role="group"
      aria-label="筛选游戏"
      className="-mx-2 flex items-center gap-3 overflow-x-auto px-2 py-2"
    >
      {groups.map(([name, title]) => {
        const items = facets?.filter((item) => item.kind === name);
        const selected = filters[name] ?? [];
        const menuId = id + name;
        return (
          <div key={name} className="filter-group shrink-0">
            <button
              type="button"
              className="key"
              popoverTarget={menuId}
              disabled={!items?.length}
              data-active={selected.length > 0}
            >
              {title}{selected.length > 0 && ` (${selected.length})`}
              <ChevronDown size={16} aria-hidden="true" />
            </button>
            <div id={menuId} popover="auto" role="group" aria-label={title} className="filter-menu">
              {items?.map((item) => (
                <label
                  key={item.key}
                  className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 text-sm font-bold hover:bg-inset has-checked:bg-accent"
                >
                  <input
                    type="checkbox"
                    className="size-4 shrink-0 cursor-pointer accent-black"
                    checked={selected.includes(item.key)}
                    onChange={() => update(toggle(filters, name, item.key))}
                  />
                  <span className="wrap-anywhere">{label(name, item.label)}</span>
                  <span className="ml-auto text-xs tabular-nums opacity-75">{item.count}</span>
                </label>
              ))}
            </div>
          </div>
        );
      })}
      <div className="filter-group shrink-0">
        <button
          type="button"
          className="key"
          popoverTarget={resourceMenu}
          data-active={resourceCount > 0}
        >
          资源{resourceCount > 0 && ` (${resourceCount})`}
          <ChevronDown size={16} aria-hidden="true" />
        </button>
        <div id={resourceMenu} popover="auto" role="group" aria-label="资源" className="filter-menu">
          {resources.map(([name, title, selected]) => (
            <label
              key={name}
              className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 text-sm font-bold hover:bg-inset has-checked:bg-accent"
            >
              <input
                type="checkbox"
                className="size-4 shrink-0 cursor-pointer accent-black"
                checked={selected}
                onChange={() => update({ ...filters, [name]: selected ? undefined : 1 })}
              />
              <span>{title}</span>
            </label>
          ))}
        </div>
      </div>
    </div>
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
