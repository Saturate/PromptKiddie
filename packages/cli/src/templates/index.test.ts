import { describe, it, expect } from "vitest";
import { renderMcpJson, renderPkConfig, renderSettings, renderEnv, type WorkspaceVars } from "./index.js";

const VARS: WorkspaceVars = {
  name: "Test Engagement",
  engagementId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
  slug: "test-engagement",
  target: "10.10.10.1",
  type: "ctf",
  scope: "test scope",
  apiUrl: "http://localhost:3200",
  pkRoot: "/opt/pk",
  databaseUrl: "postgres://pk:pk@localhost:5432/promptkiddie",
};

describe("renderMcpJson", () => {
  it("produces valid JSON with both MCP servers", () => {
    const raw = renderMcpJson(VARS);
    const parsed = JSON.parse(raw);
    expect(parsed.mcpServers.promptkiddie).toBeDefined();
    expect(parsed.mcpServers["promptkiddie-tooling"]).toBeDefined();
  });

  it("points MCP server args at pkRoot dist files", () => {
    const parsed = JSON.parse(renderMcpJson(VARS));
    expect(parsed.mcpServers.promptkiddie.args[0]).toBe(
      "/opt/pk/packages/mcp-server/dist/index.js",
    );
    expect(parsed.mcpServers["promptkiddie-tooling"].args[0]).toBe(
      "/opt/pk/packages/tooling-mcp/dist/index.js",
    );
  });

  it("sets DATABASE_URL from vars", () => {
    const parsed = JSON.parse(renderMcpJson(VARS));
    expect(parsed.mcpServers.promptkiddie.env.DATABASE_URL).toBe(VARS.databaseUrl);
  });

  it("sets PK_TOOLING_CONTAINER to pk-worker-<slug>", () => {
    const parsed = JSON.parse(renderMcpJson(VARS));
    expect(parsed.mcpServers["promptkiddie-tooling"].env.PK_TOOLING_CONTAINER).toBe(
      "pk-worker-test-engagement",
    );
  });
});

describe("renderPkConfig", () => {
  it("produces TOML with the API URL", () => {
    const toml = renderPkConfig(VARS);
    expect(toml).toContain('[api]');
    expect(toml).toContain('url = "http://localhost:3200"');
  });
});

describe("renderSettings", () => {
  it("allows PK MCP tools and pk CLI", () => {
    const parsed = JSON.parse(renderSettings(VARS));
    const allow: string[] = parsed.permissions.allow;
    expect(allow).toContain("mcp__promptkiddie__*");
    expect(allow).toContain("mcp__promptkiddie-tooling__*");
    expect(allow).toContain("Bash(pk *)");
  });
});

describe("renderEnv", () => {
  it("includes engagement ID and API URL", () => {
    const env = renderEnv(VARS);
    expect(env).toContain(`PK_ENGAGEMENT=${VARS.engagementId}`);
    expect(env).toContain(`PK_API_URL=${VARS.apiUrl}`);
  });
});
