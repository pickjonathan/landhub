import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, type RawBodyRequest, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { Person } from '../auth/people.service';
import { Public, Who } from '../auth/session';
import { parse } from '../core/parse';
import { EndpointChange, EndpointFields, EndpointsService } from './endpoints.service';

@Controller()
export class HooksController {
  constructor(private readonly endpoints: EndpointsService) {}

  @Public()
  @Post('hooks/:id')
  async receive(@Param('id') id: string, @Req() req: RawBodyRequest<Request>, @Res() res: Response) {
    const { status, body } = await this.endpoints.receive(id, req.headers, req.rawBody ?? Buffer.alloc(0));
    res.status(status).json(body);
  }

  @Get('v1/endpoints')
  list(@Who() me: Person) {
    return this.endpoints.list(me);
  }
  @Post('v1/endpoints')
  create(@Who() me: Person, @Body() body: unknown) {
    return this.endpoints.create(me, parse(EndpointFields, body));
  }
  @Patch('v1/endpoints/:id')
  change(@Who() me: Person, @Param('id') id: string, @Body() body: unknown) {
    return this.endpoints.change(me, id, parse(EndpointChange, body));
  }
  @Delete('v1/endpoints/:id')
  async remove(@Who() me: Person, @Param('id') id: string) {
    await this.endpoints.remove(me, id);
    return { ok: true };
  }
  @Post('v1/endpoints/:id/test')
  @HttpCode(201)
  test(@Who() me: Person, @Param('id') id: string, @Body() body: unknown) {
    return this.endpoints.test(me, id, parse(z.object({ text: z.string().trim().min(1).max(15_000) }), body).text);
  }
}
