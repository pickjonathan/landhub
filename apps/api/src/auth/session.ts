import { type CanActivate, createParamDecorator, type ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { HubError } from '../core/errors';
import { type Person, PeopleService } from './people.service';

export interface HubRequest extends Request {
  person?: Person;
  session?: { token: string; endsAt: Date; firstVisit: boolean };
}

const PUBLIC = 'hub:public';
/** A route anyone may call. Every other route needs a signed-in person. */
export const Public = () => SetMetadata(PUBLIC, true);
export const Who = createParamDecorator((_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<HubRequest>().person);

export const cookieName = (secure: boolean, name: string) => (secure ? `__Host-${name}` : name);
export function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}
export const setCookie = (res: Response, secure: boolean, name: string, value: string, seconds: number) =>
  res.cookie(cookieName(secure, name), value, { httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge: seconds * 1000 });
export const dropCookie = (res: Response, secure: boolean, name: string) => res.clearCookie(cookieName(secure, name), { httpOnly: true, sameSite: 'lax', secure, path: '/' });

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly people: PeopleService,
  ) {}

  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<HubRequest>();
    const open = this.reflector.getAllAndOverride<boolean>(PUBLIC, [ctx.getHandler(), ctx.getClass()]);
    const token = readCookie(req, '__Host-hub_session') ?? readCookie(req, 'hub_session');
    if (token) {
      const s = await this.people.bySession(token);
      if (s) {
        req.person = s.person;
        req.session = { token, endsAt: s.endsAt, firstVisit: s.firstVisit };
      }
    }
    if (open) return true;
    if (!req.person) throw new HubError(401, 'Sign in first.');
    // Another site's page can make a browser send the cookie, but not this header.
    if (!['GET', 'HEAD'].includes(req.method) && req.headers['x-hub-request'] !== '1') throw new HubError(403, 'This request did not come from the hub’s own site.');
    return true;
  }
}
