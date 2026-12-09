// Conformance check: the official MCP client (a dev-only dependency, never in the image) talks to our server over real
// Streamable HTTP in both protocol eras. If the specification moves and our server does not, this is the test that fails.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { NOTICE } from "../src/mcp/config.ts";
import { workspace } from "./mcp-fixture.ts";
import { start } from "./mcp-helpers.ts";

const w = workspace();
const s = await start(w.publicDb, { limits: { clientBurst: 1e6, clientPerMinute: 1e6, globalBurst: 1e6, globalPerMinute: 1e6, maxInFlight: 1000 } });
after(async () => {
  await s.close();
  w.cleanup();
});

async function connected(options: ConstructorParameters<typeof Client>[1]) {
  const client = new Client({ name: "conformance-test", version: "1.0.0" }, options);
  await client.connect(new StreamableHTTPClientTransport(new URL(s.url)));
  return client;
}

const text = (r: any): any => JSON.parse(r.content[0].text);

test("official client, legacy era (initialize handshake, 2025-11-25)", async () => {
  const client = await connected({});
  try {
    assert.equal(client.getProtocolEra(), "legacy");
    assert.equal(client.getNegotiatedProtocolVersion(), "2025-11-25");
    assert.equal(client.getServerVersion()?.name, "ca-ai-jobs-mcp");
    assert.match(client.getInstructions() ?? "", /third-party/);

    const tools = await client.listTools();
    assert.deepEqual(tools.tools.map((t) => t.name), ["search_jobs", "get_job", "list_companies", "get_stats"]);

    const found: any = await client.callTool({ name: "search_jobs", arguments: { category: "fde" } });
    assert.equal(found.isError, false);
    assert.equal(found.structuredContent.jobs[0].title, "Forward Deployed Engineer");
    assert.equal(found.structuredContent.notice, NOTICE);
    assert.deepEqual(text(found), found.structuredContent);

    const invalid: any = await client.callTool({ name: "search_jobs", arguments: { limit: 1000 } });
    assert.equal(invalid.isError, true);
    assert.equal(invalid.structuredContent.error.code, "invalid_arguments");
  } finally {
    await client.close();
  }
});

test("official client, modern era pinned to 2026-07-28 (no initialize, per-request metadata)", async () => {
  const client = await connected({ versionNegotiation: { mode: { pin: "2026-07-28" } } });
  try {
    assert.equal(client.getProtocolEra(), "modern");
    assert.equal(client.getNegotiatedProtocolVersion(), "2026-07-28");
    assert.equal(client.getServerVersion()?.name, "ca-ai-jobs-mcp");
    assert.match(client.getInstructions() ?? "", /third-party/);

    const tools = await client.listTools();
    assert.equal(tools.tools.length, 4);
    for (const t of tools.tools) assert.equal(t.annotations?.readOnlyHint, true);

    const stats: any = await client.callTool({ name: "get_stats", arguments: {} });
    assert.equal(stats.isError, false);
    assert.equal(stats.structuredContent.total_jobs, 10);

    const job: any = await client.callTool({ name: "get_job", arguments: { job_id: "ashby:acme:d1" } });
    assert.equal(job.structuredContent.job.duplicate_hint.group_size, 2);

    const missing: any = await client.callTool({ name: "get_job", arguments: { job_id: "ashby:acme:closed1" } });
    assert.equal(missing.isError, true);
    assert.equal(missing.structuredContent.error.code, "not_found");
  } finally {
    await client.close();
  }
});

test("official client in auto mode picks the modern era", async () => {
  const client = await connected({ versionNegotiation: { mode: "auto" } });
  try {
    assert.equal(client.getProtocolEra(), "modern");
    const companies: any = await client.callTool({ name: "list_companies", arguments: {} });
    assert.equal(companies.structuredContent.total_companies, 2);
  } finally {
    await client.close();
  }
});
