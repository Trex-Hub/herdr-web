// Sending a message's images in the message itself (pi-live 0.3 `content`) instead of as file paths in its text. pi keeps the order of
// the images and not where they sat in the text, so each image is labelled by its place in the order, and the text is renumbered to say so.
import type { ChatImage } from "@herdr-web/protocol";

/**
 * The text with each marker of an attached image written as `[Image #i]`, i counting from 1 in the order the markers first appear in
 * the text, and the images in that same order: block i is the one the text calls `[Image #i]`, whatever numbers the composer gave
 * them. One pass, so `#2` becoming `#1` is not turned into `#2` again. A marker repeated in the text keeps its one number.
 *
 * Null when the text has a marker with no image attached (one typed by hand, or a bubble's text copied back): the renumbered labels
 * could then say the wrong thing, so such a message is not sent this way.
 */
export function renumber(text: string, images: ChatImage[]): { text: string; order: ChatImage[] } | null {
  const attached = new Map(images.map((image) => [image.n, image]));
  const labels = new Map<number, number>();
  const order: ChatImage[] = [];
  let stray = false;
  const renumbered = text.replace(/\[Image #([1-9]\d?)\]/g, (marker, digits: string) => {
    const image = attached.get(Number(digits));
    if (image === undefined) {
      stray = true;
      return marker;
    }
    let label = labels.get(image.n);
    if (label === undefined) {
      order.push(image);
      label = order.length;
      labels.set(image.n, label);
    }
    return `[Image #${label}]`;
  });
  return stray ? null : { text: renumbered, order };
}

/** "1 image", "2 images". */
export function imagesOf(count: number): string {
  return `${count} image${count === 1 ? "" : "s"}`;
}

/** The length of `size` bytes as base64 (with its padding). */
export function base64Length(size: number): number {
  return 4 * Math.ceil(size / 3);
}
