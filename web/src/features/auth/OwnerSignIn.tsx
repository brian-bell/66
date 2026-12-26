import { useState, type FormEvent } from "react";
import { saveApiKey, verifyApiKey } from "../../api/auth.ts";
import { blackAndGold } from "../../themes/black-and-gold/theme.ts";

export function OwnerSignIn() {
  const [value, setValue] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const candidate = value.trim();

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!candidate || pending) return;
    if (!/^[A-Za-z0-9_-]+$/.test(candidate)) {
      setNotice("Enter the API key from your 66 configuration.");
      return;
    }

    setPending(true);
    setNotice("");
    try {
      if (!await verifyApiKey(candidate)) {
        setNotice("The API key was rejected.");
        return;
      }
      try {
        saveApiKey(candidate);
      } catch {
        setNotice("This browser couldn’t save the API key. Allow local storage for 66 and try again.");
      }
    } catch {
      setNotice("Couldn’t reach 66. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="signin">
      <form className="signin-panel" onSubmit={signIn}>
        <img src={blackAndGold.logo} alt="66" />
        <h1>Sign in</h1>
        <label htmlFor="api-key">API key</label>
        <input id="api-key" type="password" autoComplete="off" spellCheck={false} value={value}
          disabled={pending} onChange={(event) => setValue(event.target.value)} required />
        {notice && <p role="alert">{notice}</p>}
        <button type="submit" disabled={!candidate || pending}>{pending ? "Checking key…" : "Sign in"}</button>
      </form>
    </main>
  );
}
