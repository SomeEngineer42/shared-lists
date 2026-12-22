import { render } from "preact";
import { App } from "./app";
import { handleLinks } from "./router";
import { store } from "./store";
import "./style.css";

store.start();
handleLinks();
render(<App />, document.getElementById("app")!);

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js");
}
