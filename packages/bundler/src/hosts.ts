// The build's `network` option. The app checks addresses in packages/host/workers/allowed-hosts.ts.
/**
 * Checks the names of a list and gives them in the form that addresses have: `example.com`,
 * `*.example.com` for the names below it, and either with a port.
 */
export function hostList(hosts: readonly string[]): string[] {
  return hosts.map((host) => {
    const [, below = "", name = "", port = ""] =
      /^(\*\.)?(\[[\da-f:.]+\]|[^\s/:*?#@\\[\]]+)(:\d+)?$/i.exec(host) ?? [];
    const url = name && URL.parse(`http://${name}${port}`);
    // The address drops port 80.
    if (url) return below + url.hostname + port;
    throw new Error(
      `"${host}" is not a host. Write it like example.com, *.example.com or localhost:8080.`,
    );
  });
}

/** Checks the build's `webAddress` option, the page's address on the web, and completes it. */
export function webAddressOf(address: string, phone = false): string {
  const url = URL.parse(address);
  if (
    !url ||
    !/^https?:$/.test(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error(
      `"${address}" is not the web address of a game. Write it like https://play.example.com/ or https://example.com/game/.`,
    );
  if (phone && url.protocol === "http:")
    throw new Error(
      `"${address}" has to start with https:, as a phone app reaches no other server.`,
    );
  // Any other last part is a folder.
  if (!/(?:\/|\.html?)$/.test(url.pathname)) url.pathname += "/";
  return url.href;
}

/** What the `network` option says: whether the app has a network, and for which hosts. */
export function networkOf(option: boolean | readonly string[] = true): {
  readonly network: boolean;
  readonly hosts?: readonly string[];
} {
  if (option === true) return { network: true };
  const hosts = option ? hostList(option) : [];
  return { network: hosts.length > 0, hosts };
}
