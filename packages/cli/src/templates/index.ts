export interface WorkspaceVars {
  apiUrl: string;
  pkRoot: string;
  databaseUrl: string;
}

export interface EngageVars {
  name: string;
  engagementId: string;
  slug: string;
  target: string;
  type: string;
  scope: string;
}

export function renderWorkspaceMd(): string {
  return `# PK Workspace

This is a shared PromptKiddie workspace. Multiple engagements live here;
each has its own evidence subdirectory and worker container, but they
share this config and session.

## Picking the active engagement

Use the PK MCP tools (\`list_engagements\`, \`get_engagement\`,
\`get_context\`) or the CLI (\`pk engagement list\`, \`pk engagement use <id>\`)
to find and select the engagement you are working on. All write tools
take an \`engagementId\` parameter.

## Your role (orchestrator mode)

You plan and delegate. Attack tools run inside worker containers, not on
the host. Use \`pk exec\` or the tooling MCP for all target interaction.

## Evidence

Evidence files go under \`<slug>/recon/\`, \`<slug>/enum/\`, \`<slug>/exploit/\`,
\`<slug>/loot/\`, \`<slug>/report/\`. Register each with \`pk evidence add\` so
it is hashed and linked in the DB.

## Quick reference

\`\`\`bash
pk engagement list                 # all engagements
pk engagement use <id>             # set active
pk engagement show                 # full state dump
pk engage "Name" --target <ip>     # create new engagement + evidence dir
pk exec -- nmap -Pn -sT \$TARGET    # run tool in worker (auto-logged)
pk finding list                    # findings
pk service list                    # services
pk objective list                  # CTF objectives
\`\`\`
`;
}

export function renderEnv(v: WorkspaceVars): string {
  return `PK_API_URL=${v.apiUrl}
`;
}

export function renderGitignore(): string {
  return `.env
engagements/
.pk/
node_modules/
vpn/
`;
}

export function renderSettings(_v?: WorkspaceVars): string {
  return JSON.stringify({
    permissions: {
      allow: [
        "mcp__promptkiddie__*",
        "mcp__promptkiddie-tooling__*",
        "Bash(pk *)",
      ],
    },
  }, null, 2);
}

export function renderMcpJson(v: WorkspaceVars): string {
  return JSON.stringify({
    mcpServers: {
      promptkiddie: {
        command: "node",
        args: [`${v.pkRoot}/packages/mcp-server/dist/index.js`],
        env: {
          DATABASE_URL: v.databaseUrl,
        },
      },
      "promptkiddie-tooling": {
        command: "node",
        args: [`${v.pkRoot}/packages/tooling-mcp/dist/index.js`],
        env: {
          PK_TOOLING_CONTAINER: "pk-worker",
        },
      },
    },
  }, null, 2) + "\n";
}

export function renderPkConfig(v: WorkspaceVars): string {
  return `[api]\nurl = "${v.apiUrl}"\n`;
}
