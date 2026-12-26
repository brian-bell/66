const storageKey = "66:api-key";
const listeners = new Set<() => void>();

function readKey() {
  try {
    return localStorage.getItem(storageKey);
  } catch {
    return null;
  }
}

let key = readKey();

function updateKey(next: string | null) {
  if (key === next) return;
  key = next;
  for (const notify of listeners) notify();
}

window.addEventListener("storage", (event) => {
  if (event.storageArea === localStorage && (event.key === storageKey || event.key === null)) updateKey(readKey());
});

export const savedApiKey = () => key;

export function subscribeToApiKey(notify: () => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

export async function verifyApiKey(candidate: string) {
  const response = await fetch("/api/chat", {
    method: "HEAD",
    headers: { Authorization: `Bearer ${candidate}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 401) return false;
  if (!response.ok) throw new Error("Couldn’t verify the API key.");
  return true;
}

export function saveApiKey(candidate: string) {
  localStorage.setItem(storageKey, candidate);
  updateKey(candidate);
}

export function signOut() {
  try {
    localStorage.removeItem(storageKey);
  } finally {
    updateKey(null);
  }
}

export async function apiFetch(path: string, options?: RequestInit) {
  const current = key;
  const headers = new Headers(options?.headers);
  if (current) headers.set("Authorization", `Bearer ${current}`);
  const response = await fetch(path, { ...options, headers });
  if (response.status === 401 && current === key) signOut();
  return response;
}
