import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { Gallery } from "./components/gallery";
import { parseSearch, stringifySearch, validateSearch } from "./lib/game-link";
import "./styles.css";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1 } },
});

const routeTree = createRootRoute({
  validateSearch,
  component: Gallery,
});
const router = createRouter({ routeTree, parseSearch, stringifySearch, scrollRestoration: true });
declare module "@tanstack/react-router" {
  interface HistoryState {
    fromGallery?: boolean;
  }
  interface Register {
    router: typeof router;
  }
}

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <RouterProvider router={router} />
  </QueryClientProvider>,
);
