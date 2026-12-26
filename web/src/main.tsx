import "@fontsource-variable/inter";
import "./styles.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { savedApiKey, subscribeToApiKey } from "./api/auth.ts";
import { OwnerSignIn } from "./features/auth/OwnerSignIn.tsx";
import { createAppRouter } from "./routes/router.tsx";

function AuthenticatedApp() {
  const [client] = useState(() => new QueryClient());
  const [router] = useState(createAppRouter);
  return (
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}

function App() {
  const key = useSyncExternalStore(subscribeToApiKey, savedApiKey);
  return key ? <AuthenticatedApp key={key} /> : <OwnerSignIn />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
