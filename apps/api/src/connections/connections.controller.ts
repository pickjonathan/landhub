import { Body, Controller, Delete, Get, Param, Put } from '@nestjs/common';
import { z } from 'zod';
import type { Person } from '../auth/people.service';
import { Who } from '../auth/session';
import { parse } from '../core/parse';
import { ConnectionsService } from './connections.service';

@Controller('v1/connections')
export class ConnectionsController {
  constructor(private readonly connections: ConnectionsService) {}
  @Get()
  list(@Who() me: Person) {
    return this.connections.list(me);
  }
  @Put(':provider')
  connect(@Who() me: Person, @Param('provider') provider: string, @Body() body: unknown) {
    return this.connections.connect(me, ConnectionsService.provider(provider), parse(z.object({ token: z.string().trim() }), body).token);
  }
  @Delete(':provider')
  async disconnect(@Who() me: Person, @Param('provider') provider: string) {
    await this.connections.disconnect(me, ConnectionsService.provider(provider));
    return { ok: true };
  }
}
