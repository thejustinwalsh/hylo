// What the page and a worker get from the game's web address, for `--web-address`.
// run.mjs has the server. It answers with the method and the Origin of each request.
const text = async (...request) => {
  try {
    return await (await fetch(...request)).text();
  } catch (error) {
    return error.name;
  }
};
const socket = () =>
  new Promise((done) => {
    try {
      const socket = new WebSocket(location.origin.replace("http", "ws") + "/play");
      socket.onmessage = ({ data }) => {
        done(data);
        socket.close();
      };
      socket.onerror = socket.onclose = () => done("error");
    } catch (error) {
      done(error.name);
    }
  });
const own = async (address) => {
  try {
    return (await (await fetch(address)).json()).from;
  } catch (error) {
    return error.name;
  }
};

export const online = async () => ({
  origin: location.origin,
  get: await text("/api/get"),
  post: await text(new URL("/api/post", location.href), { method: "POST", body: "a" }),
  socket: await socket(),
  file: await own("/level.json"),
  wholeAddress: await own(new URL("/level.json", location.href)),
});
