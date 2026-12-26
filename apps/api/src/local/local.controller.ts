import { Body, Controller, Get, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { AgentsService } from '../agents/agents.service';
import type { Person } from '../auth/people.service';
import { Who } from '../auth/session';
import { notFound } from '../core/errors';
import { parse } from '../core/parse';
import { LocalService } from './local.service';

const Change = z.object({
  use: z.string().max(60).optional(),
  agent: z.object({ id: z.string().max(60), tool: z.string().max(60).optional(), folder: z.string().max(2000).optional() }).optional(),
  custom: z.array(z.object({ name: z.string().min(1).max(40), command: z.string().min(1).max(1000) })).max(10).optional(),
  gateway: z.object({ on: z.boolean(), url: z.string().max(300), model: z.string().max(200), key: z.string().max(500).optional() }).optional(),
});

/** The desktop app's settings for the coding tools on this computer. Not reachable for MCP clients: these choose programs to run. */
@Controller('v1/local')
export class LocalController {
  constructor(
    private readonly local: LocalService,
    private readonly agents: AgentsService,
  ) {}

  @Get()
  view(@Query('fresh') fresh?: string) {
    if (!this.local.on) throw notFound();
    return this.local.view(fresh === '1');
  }
  @Put()
  async change(@Who() me: Person, @Body() body: unknown) {
    if (!this.local.on) throw notFound();
    const c = parse(Change, body);
    if (c.agent) await this.agents.runnable(c.agent.id, me);
    return this.local.change(c);
  }
}
