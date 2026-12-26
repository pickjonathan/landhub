import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Response } from 'express';

/** A refusal with a sentence for the person. Anything else thrown is a bug: logged, and answered without details. */
export class HubError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly problems?: string[],
  ) {
    super(message);
  }
}
export const notFound = (what = 'That') => new HubError(404, `${what} doesn't exist, or you can't see it.`);

@Catch()
export class HubErrorFilter implements ExceptionFilter {
  private readonly log = new Logger('Api');
  catch(error: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) return void res.end();
    if (error instanceof HubError) return void res.status(error.status).json({ error: error.message, ...(error.problems && { problems: error.problems }) });
    if (error instanceof HttpException) return void res.status(error.getStatus()).json({ error: error.getStatus() === 404 ? 'Not found.' : error.message });
    const status = (error as { status?: number })?.status;
    if (typeof status === 'number' && status >= 400 && status < 500) return void res.status(status).json({ error: 'The request could not be read.' });
    this.log.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
    res.status(500).json({ error: 'Something went wrong in the hub. Try again.' });
  }
}
