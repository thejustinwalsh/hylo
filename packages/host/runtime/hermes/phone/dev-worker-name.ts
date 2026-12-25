/** The unit of dev-worker.ts for a script of the server. phone-compile.ts gives it this name. */
export const workerOf = (base: string) => (href: string) =>
  /^(?:blob|data):/.test(href) || href.startsWith(new URL(base).origin + "/")
    ? "worker-live"
    : undefined;
