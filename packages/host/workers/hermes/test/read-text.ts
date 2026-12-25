// For run-text.ts in the Web Platform Tests on Hermes. Apps on Hermes have no text workers.
import { native } from "../../../runtime/hermes/native.ts";

export function read(href: string): string {
  if (href.startsWith("data:")) return decodeURIComponent(href.slice(href.indexOf(",") + 1));
  const bytes = native.readFile(decodeURIComponent(href.replace("file://", "")));
  if (!bytes) throw new Error(href + " does not exist");
  return new TextDecoder().decode(bytes);
}
