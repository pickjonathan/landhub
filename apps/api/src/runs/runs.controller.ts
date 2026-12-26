import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { Person } from '../auth/people.service';
import { type HubRequest, Who } from '../auth/session';
import { DbService, type RunChange } from '../core/db.service';
import { Limiter } from '../core/limiter';
import { parse } from '../core/parse';
import { RunsService } from './runs.service';

@Controller('v1/runs')
export class RunsController {
  private readonly starts = new Limiter(30, 60_000);
  constructor(
    private readonly runs: RunsService,
    private readonly db: DbService,
  ) {}

  @Post()
  start(@Who() me: Person, @Body() body: unknown) {
    const b = parse(z.object({ agent: z.string().max(60), input: z.string() }), body);
    this.starts.hit(me.id);
    return this.runs.startFromSite(me, b.agent, b.input);
  }
  @Get()
  list(@Who() me: Person, @Query('whose') whose?: string) {
    return this.runs.list(me, whose === 'org' ? 'org' : 'me');
  }

  /** A stream lasts as long as the session at most; the browser then reconnects and is told to sign in. */
  private stream(req: Request, res: Response) {
    res.set({ 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no' });
    res.flushHeaders();
    const beat = setInterval(() => res.write(': here\n\n'), 20_000);
    const left = ((req as HubRequest).session?.endsAt.getTime() ?? 0) - Date.now();
    const end = setTimeout(() => res.end(), Math.max(0, Math.min(left, 3_600_000)));
    const stops: (() => void)[] = [() => clearInterval(beat), () => clearTimeout(end)];
    res.on('close', () => stops.forEach((f) => f()));
    return { send: (event: string, data: unknown) => void (res.writableEnded || res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)), onClose: (f: () => void) => stops.push(f) };
  }

  @Get('stream')
  changes(@Who() me: Person, @Req() req: Request, @Res() res: Response) {
    const s = this.stream(req, res);
    const on = (c: RunChange) => this.runs.canSee(me, c) && s.send('changed', { id: c.root });
    this.db.changes.on('change', on);
    s.onClose(() => this.db.changes.off('change', on));
  }

  @Get(':id')
  detail(@Who() me: Person, @Param('id') id: string) {
    return this.runs.detail(me, id);
  }

  @Get(':id/stream')
  async follow(@Who() me: Person, @Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    const first = await this.runs.detail(me, id);
    const s = this.stream(req, res);
    let busy = false;
    let again = false;
    let closed = false;
    const push = async () => {
      if (busy) return void (again = true);
      busy = true;
      do {
        again = false;
        const run = await this.runs.detail(me, id).catch(() => undefined);
        if (run && !closed) s.send('run', run);
      } while (again && !closed);
      busy = false;
    };
    const on = (c: RunChange) => c.root === id && void push();
    this.db.changes.on('change', on);
    s.onClose(() => {
      closed = true;
      this.db.changes.off('change', on);
    });
    s.send('run', first);
  }

  @Post(':id/answer')
  @HttpCode(200)
  answer(@Who() me: Person, @Param('id') id: string, @Body() body: unknown) {
    return this.runs.answer(me, id, parse(z.object({ approval: z.string(), yes: z.boolean().optional(), text: z.string().max(4000).optional() }), body));
  }
  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@Who() me: Person, @Param('id') id: string) {
    return this.runs.cancel(me, id);
  }
  @Post(':id/retry')
  retry(@Who() me: Person, @Param('id') id: string) {
    this.starts.hit(me.id);
    return this.runs.retry(me, id);
  }
  @Get(':id/audit')
  audit(@Who() me: Person, @Param('id') id: string) {
    return this.runs.auditOf(me, id);
  }
}
