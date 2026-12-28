import { render } from "preact";
import { App } from "./app";
import { reportProblems } from "./problems";
import { handleLinks } from "./router";
import { store } from "./store";
import "./style.css";

if (import.meta.env.PROD) reportProblems();
store.start();
handleLinks();
render(<App />, document.getElementById("app")!);

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js");
}
