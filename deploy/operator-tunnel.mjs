import { spawn } from "node:child_process";
import { createServer } from "node:net";

const [destination, container, portText = "5311"] = process.argv.slice(2);
const port = Number(portText);
if (!destination || !/^[a-zA-Z0-9][a-zA-Z0-9_.@-]*$/.test(destination) ||
    !container || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(container) ||
    !/^\d+$/.test(portText) || port < 1 || port > 65535) {
  console.error("Usage: node deploy/operator-tunnel.mjs user@docker-host heroes-container [port]");
  process.exit(1);
}

const code = `const socket = require("node:net").connect(${port}, "127.0.0.1");
  process.stdin.pipe(socket);
  socket.pipe(process.stdout);
  socket.on("error", (error) => { console.error(error.message); process.exit(1); });`;
const remote = `docker exec -i ${container} node -e '${code}'`;
const server = createServer((client) => {
  const ssh = spawn("ssh", ["-T", "-o", "BatchMode=yes", destination, remote], { stdio: ["pipe", "pipe", "inherit"] });
  ssh.on("error", (error) => { console.error(error.message); client.destroy(); });
  ssh.on("close", () => client.end());
  ssh.stdin.on("error", () => client.destroy());
  client.on("error", () => client.destroy());
  client.on("close", () => ssh.kill());
  client.pipe(ssh.stdin);
  ssh.stdout.pipe(client);
});

server.on("error", (error) => { console.error(error.message); process.exitCode = 1; });
server.listen(port, "127.0.0.1", () => console.log(`Operator console at http://127.0.0.1:${port}/`));
