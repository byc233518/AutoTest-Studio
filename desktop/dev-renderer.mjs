import path from 'node:path';
import { createServer } from 'vite';

export async function startDevRenderer(workspaceRoot, projectOrigin) {
  const server = await createServer({
    root: path.join(workspaceRoot, 'frontend'),
    configFile: path.join(workspaceRoot, 'vite.config.js'),
    cacheDir: path.join(workspaceRoot, 'node_modules', '.vite', 'desktop'),
    server: {
      host: '127.0.0.1',
      cors: false,
      proxy: { '/api': projectOrigin, '/reports': projectOrigin }
    }
  });

  try {
    await server.listen();
    const { port } = server.httpServer.address();
    return {
      origin: `http://127.0.0.1:${port}`,
      close: () => server.close()
    };
  } catch (error) {
    await server.close().catch(() => {});
    throw error;
  }
}
