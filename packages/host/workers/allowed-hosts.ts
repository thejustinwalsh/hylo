// The servers that the app may reach, when the build has a list of them. Each JavaScript
// engine of an app has its own, for the page or for one worker.
let allowed: readonly string[] | undefined;

export function allowHosts(hosts: readonly string[] | undefined): void {
  allowed = hosts;
}

const ports: Record<string, string> = { "http:": "80", "ws:": "80", "https:": "443", "wss:": "443" };

/** Why the app may not reach this address, or "". */
export function refusal(url: URL): string {
  if (!allowed || !(url.protocol in ports)) return "";
  const port = url.port || ports[url.protocol];
  for (const each of allowed) {
    const [, below, name, wanted] = /^(\*\.)?(.*?)(?::(\d+))?$/.exec(each)!;
    if (wanted && wanted !== port) continue;
    if (below ? url.hostname.endsWith("." + name) : url.hostname === name) return "";
  }
  return `the build does not allow ${url.host}. Add it with --network (network: ["${url.host}"])`;
}
