import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";

import { App } from "./App";
import "./styles.css";

const container = document.getElementById("root");
if (container === null) {
  throw new Error("缺少 #root 挂载点。");
}

createRoot(container).render(
  <BrowserRouter>
    <App />
  </BrowserRouter>,
);
