import { useMutation } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { downloadChat } from "../../api/chat.ts";

export function DownloadChat({ threadId, children, className, onDownload, archive }: {
  threadId: number;
  children: ReactNode;
  className?: string;
  archive?: boolean;
  onDownload?: () => void;
}) {
  const download = useMutation({ mutationFn: (id: number) => downloadChat(id, archive), networkMode: "always" });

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
