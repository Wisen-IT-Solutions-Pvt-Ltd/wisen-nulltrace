// Run with Node.js 22.18 or later: node examples/node-service.ts
// One trace per HTTP request, without passing the trace through every function.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createNodeNullTracer } from 'wisen-nulltrace/node';

const tracer = createNodeNullTracer();
const users = new Map([['1', { name: 'Priya' }]]);

const findUser = tracer.wrap(async function findUser(id: string) {
  await new Promise((resolve) => setTimeout(resolve, 5));
  return users.get(id);
});

const server = createServer((request, response) => {
  void tracer.run(`${request.method} ${request.url}`, async (trace) => {
    const user = await findUser(request.url?.slice(1) ?? '');
    const name = trace.fallback(user?.name, 'Guest', 'default name');
    response.end(`Hello ${name}`);
  });
});

const run = async () => {
  const { port } = server.address() as AddressInfo;
  const get = (path: string) =>
    fetch(`http://localhost:${port}${path}`).then((response) => response.text());
  console.log(await Promise.all([get('/1'), get('/2')])); // [ 'Hello Priya', 'Hello Guest' ]
  server.close();
  console.log(tracer.explain('tree'));
};
server.listen(0, () => void run());
