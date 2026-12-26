import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import express, { type NextFunction, type Request, type Response } from 'express';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { AppModule } from './app.module';
import { OAuthService } from './auth/oauth.service';
import { CONFIG, type Config } from './core/config';
import { Limiter } from './core/limiter';

const PROVIDER = /^\/(oauth\/(?!interaction\/)|\.well-known\/(oauth-authorization-server|openid-configuration)$)/;
const API = /^\/(v1|auth|oauth|mcp|hooks|health|\.well-known)(\/|$)/;

export async function createApp() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
    // Pages keep a stream open: without this, stopping would wait for every one of them.
    forceCloseConnections: true,
    logger: process.env.NODE_ENV === 'production' ? ['log', 'warn', 'error', 'fatal'] : ['log', 'debug', 'warn', 'error', 'fatal'],
  });
  const config = app.get<Config>(CONFIG);
  app.disable('x-powered-by');
  app.set('trust proxy', config.TRUST_PROXY);
  app.enableShutdownHooks();

  app.use((req: Request, res: Response, next: NextFunction) => {
    res.set({ 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'content-security-policy': "frame-ancestors 'none'" });
    if (config.secure) res.set('strict-transport-security', 'max-age=31536000');
    if (/^\/(v1|auth|oauth)\//.test(req.path)) res.set('cache-control', 'no-store');
    next();
  });
  if (config.desktop) {
    // A page elsewhere can point its own name at this computer. It can't make the browser call it by the hub's.
    const names = new Set(['localhost', '127.0.0.1'].map((h) => `${h}:${new URL(config.origin).port}`));
    app.use((req: Request, res: Response, next: NextFunction) => (names.has(req.headers.host ?? '') ? next() : void res.status(421).json({ error: 'This hub is only for this computer.' })));
  }
  // Routes anyone can call without signing in.
  const open = new Limiter(120, 60_000);
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (/^\/(auth|oauth)\//.test(req.path) && !/^\/auth\/(mode$|desktop\/)/.test(req.path) && !open.allows(req.ip ?? '')) return void res.status(429).json({ error: 'Too many requests. Wait a minute and try again.' });
    next();
  });
  // The sign-in server reads its own requests, so it comes before the body parsers.
  // MCP clients register with the scopes they are about to ask for. Which ones a client gets is decided at each consent, and
  // new ones appear with every agent, so a registration isn't tied to any.
  app.use('/oauth/register', express.json({ limit: '32kb' }), (req: Request, _res: Response, next: NextFunction) => {
    if (req.body && typeof req.body === 'object') delete req.body.scope;
    next();
  });
  let provider: ReturnType<OAuthService['provider']['callback']> | undefined;
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (!PROVIDER.test(req.path)) return next();
    provider ??= app.get(OAuthService).provider.callback();
    void provider(req, res);
  });
  app.use('/hooks', express.raw({ type: () => true, limit: '1mb' }), (req: Request & { rawBody?: Buffer }, _res: Response, next: NextFunction) => {
    if (Buffer.isBuffer(req.body)) req.rawBody = req.body;
    next();
  });
  app.use('/mcp', express.json({ limit: '1mb' }));
  app.use('/v1', express.json({ limit: '256kb' }));
  app.use('/auth', express.json({ limit: '16kb' }));

  if (config.WEB_DIST) {
    const dist = resolve(config.WEB_DIST);
    if (!existsSync(join(dist, 'index.html'))) throw new Error(`WEB_DIST has no index.html: ${dist}`);
    const csp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
    app.use(express.static(dist, { index: false, setHeaders: (res, path) => void res.setHeader('cache-control', path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache') }));
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (!['GET', 'HEAD'].includes(req.method) || API.test(req.path)) return next();
      res.set({ 'content-security-policy': csp, 'cache-control': 'no-cache' }).sendFile(join(dist, 'index.html'));
    });
  }
  return { app, config };
}

async function bootstrap() {
  const { app, config } = await createApp();
  await app.listen(config.PORT, config.HOST);
  // Set when Nx waits for this server to be ready.
  if (process.env.NX_READY_SIGNAL_SOCKET) {
    try {
      const load = new Function('s', 'return import(s)') as (s: string) => Promise<{ emitReadySignal(server: unknown): boolean }>;
      (await load('@nx/js/ready-signal')).emitReadySignal(app.getHttpServer());
    } catch {
      // @nx/js isn't there outside the workspace.
    }
  }
  Logger.log(`hub on ${config.HOST}:${config.PORT}, for ${config.origin}`, 'Hub');
}

bootstrap().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
