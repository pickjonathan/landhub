import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AgentsController } from './agents/agents.controller';
import { AgentsService } from './agents/agents.service';
import { KagentDeployer } from './agents/kagent-deployer';
import { AuthController } from './auth/auth.controller';
import { DesktopController } from './auth/desktop.controller';
import { DexService } from './auth/dex.service';
import { KeysService } from './auth/keys.service';
import { OAuthService } from './auth/oauth.service';
import { PeopleService } from './auth/people.service';
import { SessionGuard } from './auth/session';
import { ConnectionsController } from './connections/connections.controller';
import { ConnectionsService } from './connections/connections.service';
import { SlackNames } from './connections/slack-names';
import { AuditService } from './core/audit.service';
import { CONFIG, loadConfig } from './core/config';
import { DbService } from './core/db.service';
import { HubErrorFilter } from './core/errors';
import { EndpointsService } from './hooks/endpoints.service';
import { HooksController } from './hooks/hooks.controller';
import { LocalController } from './local/local.controller';
import { LocalService } from './local/local.service';
import { McpController } from './mcp/mcp.controller';
import { McpService } from './mcp/mcp.service';
import { ApprovalsService } from './runs/approvals.service';
import { PartnerClient } from './runs/partner.client';
import { PolicyService } from './runs/policy.service';
import { RunWorker } from './runs/run-worker';
import { RunsController } from './runs/runs.controller';
import { RunsService } from './runs/runs.service';
import { Toolbox } from './tools/toolbox';
import { ToolServer } from './tools/tool-server';

@Module({
  controllers: [DesktopController, AuthController, LocalController, AgentsController, RunsController, ConnectionsController, HooksController, McpController],
  providers: [
    { provide: CONFIG, useFactory: () => loadConfig() },
    DbService, AuditService, KeysService, PeopleService, DexService, OAuthService,
    KagentDeployer, PartnerClient, AgentsService, RunsService, PolicyService, ApprovalsService, LocalService, RunWorker,
    ConnectionsService, SlackNames, Toolbox, ToolServer, EndpointsService, McpService,
    { provide: APP_GUARD, useClass: SessionGuard },
    { provide: APP_FILTER, useClass: HubErrorFilter },
  ],
})
export class AppModule {}
