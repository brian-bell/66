import { useMutation } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { downloadChat } from "../../api/chat.ts";

export function DownloadChat({ threadId, children, className, onDownload }: {
  threadId: number;
  children: ReactNode;
  className?: string;
  onDownload?: () => void;
}) {
  const download = useMutation({ mutationFn: downloadChat, networkMode: "always" });

  return (
    <>
      <button type="button" className={className} disabled={download.isPending}
        onClick={() => download.mutate(threadId, { onSuccess: onDownload })}>
        {children}
      </button>
      {download.isError && <span role="alert">Couldn’t export chat. Try again.</span>}
    </>
  );
}
