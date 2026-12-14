import { createServer } from 'node:net';
const server = createServer();
server.listen(0, '127.0.0.1', () => {
  const address = server.address();
  void (console.log(typeof address === 'object' && address !== null ? address.port : 0), server.close());
});
