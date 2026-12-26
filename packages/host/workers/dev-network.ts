// The first module of the page and of each worker beside a dev server.
import { limitNetwork } from "./limit-network.ts";

const hosts = process.env.HYLO_DEV_HOSTS;
if (hosts) limitNetwork(JSON.parse(hosts) as string[]);
