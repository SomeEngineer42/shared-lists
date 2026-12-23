import { AccountPage } from "./pages/account";
import { GroupPage } from "./pages/group";
import { HomePage } from "./pages/home";
import { JoinPage } from "./pages/join";
import { ListPage } from "./pages/list";
import { ShopPage } from "./pages/shop";
import { WelcomePage } from "./pages/welcome";
import { links, useRoute } from "./router";
import { store, useStore } from "./store";

export function App() {
  const route = useRoute();
  const { groups, toast, signingIn } = useStore();
  const group = "groupId" in route ? groups.find((g) => g.id === route.groupId) : undefined;

  let page;
  if (signingIn) page = <main class="page welcome">Getting your lists…</main>;
  else if (route.page === "join") page = <JoinPage key={route.groupId} {...route} />;
  else if (route.page === "account") page = <AccountPage />;
  else if (groups.length === 0) page = <WelcomePage />;
  else if (route.page === "home") page = <HomePage groups={groups} />;
  else if (!group) page = <Missing />;
  else if (route.page === "group") page = <GroupPage key={group.id} group={group} />;
  else if (route.page === "shop") {
    page = <ShopPage key={route.shopId} {...route} group={group} />;
  } else page = <ListPage key={route.listId} group={group} listId={route.listId} />;

  return (
    <>
      {page}
      <div class="toast-area" role="status">
        {toast && (
          <div class="toast">
            <span>{toast.text}</span>
            {toast.undo && (
              <button
                type="button"
                onClick={() => {
                  store.hideToast();
                  toast.undo!();
                }}
              >
                Undo
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );
}

export function Missing() {
  return (
    <main class="page">
      <h1>That list isn’t on this device</h1>
      <p>It may have been deleted, or you may need a new invite link to open it here.</p>
      <a class="button" href={links.home}>
        Go to my lists
      </a>
    </main>
  );
}
