import { useEffect, useState } from "preact/hooks";

export type Route =
  | { page: "home" }
  | { page: "account" }
  | { page: "group"; groupId: string }
  | { page: "list"; groupId: string; listId: string }
  | { page: "shop"; groupId: string; listId: string; shopId: string }
  | { page: "join"; groupId: string; invite: string };

export const links = {
  home: "/",
  account: "/account",
  group: (groupId: string) => `/g/${groupId}`,
  list: (groupId: string, listId: string) => `/g/${groupId}/${listId}`,
  shop: (groupId: string, listId: string, shopId: string) => `/g/${groupId}/${listId}/${shopId}`,
  /** The secret comes after the #, which browsers never send to a server. */
  invite: (groupId: string, secret: string) => `${location.origin}/join#${groupId}.${secret}`,
};

function parse(): Route {
  const [, first, groupId, listId, shopId] = location.pathname.split("/");
  if (first === "join") {
    const [group = "", invite = ""] = location.hash.slice(1).split(".");
    return { page: "join", groupId: group, invite };
  }
  if (first === "account") return { page: "account" };
  if (first === "g" && groupId) {
    if (listId && shopId) return { page: "shop", groupId, listId, shopId };
    return listId ? { page: "list", groupId, listId } : { page: "group", groupId };
  }
  return { page: "home" };
}

export function go(path: string, options: { replace?: boolean } = {}): void {
  history[options.replace ? "replaceState" : "pushState"](null, "", path);
  dispatchEvent(new PopStateEvent("popstate"));
}

export function useRoute(): Route {
  const [route, setRoute] = useState(parse);
  useEffect(() => {
    const update = () => {
      setRoute(parse());
      scrollTo(0, 0);
    };
    addEventListener("popstate", update);
    addEventListener("hashchange", update);
    return () => {
      removeEventListener("popstate", update);
      removeEventListener("hashchange", update);
    };
  }, []);
  return route;
}

/** Turns clicks on links within the app into page changes without a reload. */
export function handleLinks(): void {
  document.addEventListener("click", (event) => {
    const link = (event.target as Element).closest?.("a");
    if (!link || link.origin !== location.origin || link.target) return;
    // Signing in leaves the app.
    if (link.pathname.startsWith("/api/")) return;
    if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey) {
      return;
    }
    event.preventDefault();
    go(link.pathname + link.hash);
  });
}
