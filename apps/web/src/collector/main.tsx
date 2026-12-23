import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { keepToken } from "./api";
import { createCollectorApp } from "./app";
import "../index.css";
import "../lib/theme";

// Before the router reads the address.
keepToken();

const root = document.getElementById("root");
if (!root) throw new Error("#root element missing");

createRoot(root).render(<StrictMode>{createCollectorApp()}</StrictMode>);
