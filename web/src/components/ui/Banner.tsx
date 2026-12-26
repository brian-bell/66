import { useLayoutEffect, useRef } from "react";
import type { Theme } from "../../themes/types.ts";

export function Banner({ artwork }: { artwork: Theme["banner"] }) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useLayoutEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;

    const redraw = () => {
      const width = Math.round(element.clientWidth / 2);
      const height = Math.round(element.clientHeight / 2);
      if (width < 2 || height < 2) return;
      element.width = width;
      element.height = height;
      artwork.draw(context, width, height);
    };
    redraw();
    const observer = new ResizeObserver(redraw);
    observer.observe(element);
    return () => observer.disconnect();
  }, [artwork]);

  return <canvas ref={canvas} className="banner" role="img" aria-label={artwork.description} />;
}
