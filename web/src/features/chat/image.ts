import type { ChatImage } from "../../../../shared/contracts/chat.ts";

export function imageSource(image: ChatImage) {
  return `data:${image.mimeType};base64,${image.data}`;
}

export async function readImage(file: File): Promise<ChatImage> {
  const mimeType = file.type;
  if (mimeType !== "image/png" && mimeType !== "image/jpeg") throw new Error("Choose a PNG or JPEG image.");
  if (file.size > 3 * 1024 * 1024) throw new Error("Choose an image up to 3 MB.");
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const fail = () => reject(new Error("Couldn’t open this image. Choose another."));
    reader.onerror = fail;
    reader.onload = () => {
      const src = String(reader.result);
      const image = new Image();
      image.onerror = fail;
      image.onload = () => resolve({ mimeType, data: src.slice(src.indexOf(",") + 1) });
      image.src = src;
    };
    reader.readAsDataURL(file);
  });
}
