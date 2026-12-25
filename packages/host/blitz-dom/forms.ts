// What a form sends, and its values from the page's HTML.
import type { DomDocument, DomElement } from "./dom.ts";
import { optionsOf } from "./select.ts";

const isOff = (control: DomElement) =>
  control.disabled || Boolean(control.closest("fieldset[disabled]")) || Boolean(control.closest("datalist"));

/** The names and values that a form sends, in the order of the page. */
export function* entriesOf(form: DomElement, submitter?: DomElement | null): Generator<[string, string | File]> {
  for (const control of form.elements) {
    const { type, localName } = control;
    const name = control.getAttribute("name");
    if (!name || isOff(control) || /^(fieldset|output)$/.test(localName)) continue;
    if (localName === "button" || /^(submit|reset|button|image)$/.test(type)) {
      if (control === submitter) yield [name, control.value];
    } else if (localName === "select") {
      for (const option of optionsOf(control))
        if (option.selected && !option.disabled) yield [name, option.value];
    } else if (/^(checkbox|radio)$/.test(type)) {
      if (control.checked) yield [name, control.value];
    } else if (type === "file") {
      const files = control.files!;
      if (files.length) for (const file of files) yield [name, file];
      else yield [name, new File([], "", { type: "application/octet-stream" })];
    } else yield [name, control.value];
  }
}

/** `FormData`, which can also read a form. */
export const PageFormData = class FormData extends globalThis.FormData {
  constructor(form?: unknown, submitter?: unknown) {
    super();
    if (form === undefined) return;
    if ((form as DomElement).localName !== "form")
      throw new TypeError("Failed to construct 'FormData': parameter 1 is not of type 'HTMLFormElement'.");
    for (const [name, value] of entriesOf(form as DomElement, submitter as DomElement | null))
      if (typeof value === "string") this.append(name, value);
      else this.append(name, value, value.name);
  }
};

/** Where the browser goes when the page lets it send a form. */
export function addressOf(form: DomElement, submitter: DomElement | null): { url: string; method: string } {
  const read = (name: string) => submitter?.getAttribute("form" + name) ?? form.getAttribute(name);
  const method = read("method")?.toLowerCase() === "post" ? "post" : "get";
  const url = new URL(read("action") || location.href, location.href);
  if (method === "get") {
    const query = new URLSearchParams();
    for (const [name, value] of entriesOf(form, submitter))
      query.append(name, typeof value === "string" ? value : value.name);
    url.search = query.toString();
  }
  return { url: url.href, method };
}

/** The endings of the files that an `accept` attribute allows, or none for every file. */
export function typesOf(accept: string): string[] {
  const kinds: Record<string, string> = {
    "image/*": "png jpg jpeg gif webp svg bmp avif heic ico tif tiff",
    "audio/*": "mp3 wav ogg oga m4a aac flac opus aif aiff mid midi",
    "video/*": "mp4 m4v mov webm mkv avi ogv",
    "text/*": "txt csv md html htm css xml log",
    "image/jpeg": "jpg jpeg",
    "image/svg+xml": "svg",
    "text/plain": "txt",
    "audio/mpeg": "mp3",
    "audio/mp4": "m4a",
    "model/gltf-binary": "glb",
    "model/gltf+json": "gltf",
  };
  const all = accept.toLowerCase().split(",").map((part) => part.trim()).filter(Boolean);
  const types = all.map((type) => {
    if (type.startsWith(".")) return type.slice(1);
    return kinds[type] ?? /^[a-z]+\/([a-z0-9]+)$/.exec(type)?.[1];
  });
  // A type that has no known ending must not hide the player's files.
  return types.every((type) => type !== undefined) ? types.flatMap((type) => type.split(" ")) : [];
}

/** Give the parts that Blitz does not know the values of the page's HTML. */
export function resetParts(document: DomDocument, form: DomElement): void {
  for (const control of form.elements) control.resetValue();
}
