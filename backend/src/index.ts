import { buildApp } from './app';

async function main(): Promise<void> {
  const { app, config } = await buildApp();
  try {
    await app.listen({ port: config.port, host: config.host });
    app.log.info(
      `SE Agent backend listening on http://${config.host}:${config.port} (mode=${config.llmMode})`,
    );
  } catch (error) {
    app.log.error(error);
    process.exit(1);
  }
}

void main();
