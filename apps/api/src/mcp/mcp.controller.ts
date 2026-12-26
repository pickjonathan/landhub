import { All, Controller, Get, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../auth/session';
import { DbService } from '../core/db.service';
import { McpService } from './mcp.service';

@Public()
@Controller()
export class McpController {
  constructor(
    private readonly mcp: McpService,
    private readonly db: DbService,
  ) {}
  @All('mcp')
  handle(@Req() req: Request, @Res() res: Response) {
    return this.mcp.handle(req, res);
  }
  @Get(['.well-known/oauth-protected-resource', '.well-known/oauth-protected-resource/mcp'])
  metadata(@Res({ passthrough: true }) res: Response) {
    res.set({ 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=300' });
    return this.mcp.metadata;
  }
  @Get('health')
  async health() {
    await this.db.query('select 1');
    return { ok: true };
  }
}
