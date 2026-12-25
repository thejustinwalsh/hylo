// Blitz reads the fonts, images and styles of a document from its folder. The files of an Android
// app are inside its APK, so the app puts those that a document can read into a folder of its own,
// once for each version. The build lists them in document.json.
import { documents } from "../../hermes.ts";
import { native } from "../native.ts";
import { dataFolder } from "./browser-state.ts";

export interface DocumentFiles {
  /** Changes with the files. */
  version: string;
  /** Their paths in the page's folder. */
  files: string[];
}

let from = "";
let to = "";
/** The same text with addresses that Blitz can read. */
export const readable = (text: string): string =>
  from && text.includes(from) ? text.replaceAll(from, to) : text;

export function unpackDocumentFiles(id: string): void {
  const packed = native.readFile(native.files() + "document.json");
  if (!packed) return;
  const { version, files } = JSON.parse(new TextDecoder().decode(packed)) as DocumentFiles;
  const folder = dataFolder(id) + "/document";
  const mark = folder + "/version";
  const done = native.readFile(mark);
  if (!done || new TextDecoder().decode(done) !== version) {
    native.makeFolder(folder + "/web");
    for (const name of files) {
      const path = `${folder}/web/${name}`;
      const bytes = native.readFile(`${native.files()}web/${name}`);
      native.makeFolder(path.slice(0, path.lastIndexOf("/")));
      const reason = bytes ? native.writeFile(path, bytes) : "the app does not have it";
      if (reason) return console.error(`hylo: ${path}: ${reason}`);
    }
    // Last, so that an app that ends before this starts again.
    native.writeFile(mark, new TextEncoder().encode(version).buffer);
  }
  from = `file://${encodeURI(native.files())}web/`;
  to = `file://${encodeURI(folder)}/web/`;
  documents.address = readable;
}
