import { Body, Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import type { Person } from '../auth/people.service';
import { Public, Who } from '../auth/session';
import { parse } from '../core/parse';
import { AgentsService } from './agents.service';

@Controller('v1')
export class AgentsController {
  constructor(private readonly agents: AgentsService) {}

  @Public()
  @Get('agents')
  list(@Who() me?: Person) {
    return this.agents.list(me);
  }
  @Post('drafts')
  save(@Who() me: Person, @Body() body: unknown) {
    const b = parse(z.object({ draft: z.record(z.string(), z.unknown()), agent_id: z.string().max(40).optional() }), body);
    return this.agents.saveDraft(me, b.draft, { agentId: b.agent_id, via: 'site' });
  }
  @Get('drafts/:id')
  draft(@Who() me: Person, @Param('id') id: string) {
    return this.agents.draft(me, id);
  }
  @Post('drafts/:id/publish')
  @HttpCode(200)
  publish(@Who() me: Person, @Param('id') id: string) {
    return this.agents.publish(me, id);
  }
  @Delete('drafts/:id')
  async deleteDraft(@Who() me: Person, @Param('id') id: string) {
    await this.agents.deleteDraft(me, id);
    return { ok: true };
  }
  @Post('agents/:id/pause')
  @HttpCode(200)
  pause(@Who() me: Person, @Param('id') id: string) {
    return this.agents.pause(me, id);
  }
  @Post('agents/:id/resume')
  @HttpCode(200)
  resume(@Who() me: Person, @Param('id') id: string) {
    return this.agents.resume(me, id);
  }
  @Post('agents/:id/approve')
  @HttpCode(200)
  approve(@Who() me: Person, @Param('id') id: string) {
    return this.agents.approve(me, id);
  }
  @Delete('agents/:id')
  async remove(@Who() me: Person, @Param('id') id: string) {
    await this.agents.remove(me, id);
    return { ok: true };
  }
}
