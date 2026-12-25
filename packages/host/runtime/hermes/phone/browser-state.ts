// blitz-dom/browser-state.ts for a phone: the items are saved when the app leaves
// the screen, because the system can end it there.
import { openCookies as cookies, openStorage as open } from "../../../blitz-dom/browser-state.ts";
import { on } from "./app.ts";

export { createHistory, dataFolder, eventClasses } from "../../../blitz-dom/browser-state.ts";
export const openStorage: typeof open = (file) => {
  const opened = open(file);
  on("save", opened.save);
  return opened;
};
export const openCookies: typeof cookies = (file) => {
  const opened = cookies(file);
  on("save", opened.save);
  return opened;
};
