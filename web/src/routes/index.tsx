import { createFileRoute } from "@tanstack/react-router";
import { Gallery } from "@/components/gallery";
import { fetchCatalog, type Catalog } from "@/lib/ideas";

export type HomeData = Catalog & { error: string };

export const Route = createFileRoute("/")({
  loader: async (): Promise<HomeData> => {
    try {
      const catalog = await fetchCatalog({ data: { fresh: 0 } });
      return { ...catalog, error: "" };
    } catch (err) {
      return {
        ideas: [],
        total: 0,
        error: err instanceof Error ? err.message : "加载失败",
      };
    }
  },
  component: Home,
});

function Home() {
  const data = Route.useLoaderData();
  return <Gallery initial={data} />;
}
