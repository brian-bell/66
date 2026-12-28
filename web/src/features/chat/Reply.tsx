import { Check, Clipboard } from "lucide-react";
import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

function CodeBlock({ children }: { children?: ReactNode }) {
  const code = useRef<HTMLPreElement>(null);
  const [status, setStatus] = useState<"Copy code" | "Copied" | "Copy failed">("Copy code");
  useEffect(() => {
    if (status === "Copy code") return;
    const timer = setTimeout(() => setStatus("Copy code"), 2000);
    return () => clearTimeout(timer);
  }, [status]);
  return <div className="code-block">
    <button type="button" className="composer-action" aria-live="polite" onClick={async () => {
      try {
        await navigator.clipboard.writeText(code.current?.textContent ?? "");
        setStatus("Copied");
      } catch { setStatus("Copy failed"); }
    }}>
      {status === "Copied" ? <Check /> : <Clipboard />} {status}
    </button>
    <pre ref={code}>{children}</pre>
  </div>;
}

export const Reply = memo(function Reply({ text }: { text: string }) {
  return <div className="markdown">
    <Markdown
      remarkPlugins={[remarkGfm]}
      skipHtml
      disallowedElements={["img"]}
      components={{
        pre: CodeBlock,
        a: ({ href, children }) => href ? <a href={href} target="_blank" rel="noreferrer">{children}</a> : <>{children}</>,
      }}
      urlTransform={(url) => /^(https?:\/\/|mailto:)/i.test(url) ? url : ""}
    >
      {text}
    </Markdown>
  </div>;
});
