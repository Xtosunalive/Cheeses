import { API_PATHS, SPEC_VERSION } from "@cheeses/shared";

export function App() {
  return (
    <main className="p-6 font-sans">
      <h1 className="text-base font-semibold">cheeses 0.1</h1>
      <p className="mt-2 text-xs text-neutral-600">
        Spec v{SPEC_VERSION} — API entry: <code>{API_PATHS.SYSTEM_STATUS}</code>
      </p>
    </main>
  );
}
