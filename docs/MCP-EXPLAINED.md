# MCP explained with this project

This guide explains the Model Context Protocol (MCP) using the server that ships in this repository
(`src/mcp/`, live at `https://fde-mcp.daniszwarc.cloud/mcp`). It covers who plays which role, how one
request travels, what the protocol looks like on the wire, and how to build another server.

For the exact design decisions and their reasons, read `docs/MCP-DESIGN.md`. This file is the friendly
version.

## 1. What MCP is

MCP is an open protocol that lets an AI application talk to outside programs in a standard way. The outside
program says "here are the things I can do" (tools), and the AI application can call them. Without a
standard, every AI application would need custom code for every data source. With MCP, one server works with
any application that speaks the protocol.

## 2. The three roles: host, client, server

| Role | What it is | In this project |
|---|---|---|
| **Host** | The application the person uses. It contains the model, decides when to call a tool and shows the result to the model. | Claude Code (or Claude Desktop) |
| **Client** | The piece inside the host that keeps one connection to one server and speaks the protocol. A host has one client per server. | The MCP client inside Claude Code, created by `claude mcp add` |
| **Server** | A program that exposes tools (and optionally resources and prompts). It knows nothing about the model. | `ca-ai-jobs`, the container `fde-mcp-1` on the VPS |

A useful way to remember it: the host is the restaurant customer's table, the client is the waiter assigned
to one kitchen, and the server is that kitchen. The kitchen never talks to the customer directly and does not
know who is eating.

Two consequences of this split:

- The server never calls the model. It only answers requests. All the "intelligence" stays in the host.
- Because the server is separate, the same server works with Claude Code, Claude Desktop or any other host
  that implements an MCP client.

## 3. How one request travels

You type in Claude Code: "find forward deployed engineer jobs in Ontario". This is what happens.

1. The **host** gives the model your message and the list of tools it learned from the server.
2. The model decides to call `search_jobs` with `category: "fde"` and `province: "ON"`.
3. The **client** sends an HTTPS `POST` to `https://fde-mcp.daniszwarc.cloud/mcp` with that call.
4. **Traefik** (the reverse proxy on the VPS) terminates TLS and applies three limits before the app sees
   anything: a rate limit (30 requests per minute per client, burst 10), a cap of 20 requests in flight and
   a body size cap of 8 KiB.
5. The **server** (`fde-mcp-1`) validates the arguments, filters its in-memory snapshot of the public jobs
   database and builds a JSON answer.
6. The answer goes back through the same path. It carries a marker saying the contents are untrusted
   third-party text.
7. The **client** hands the result to the host, and the model writes the final reply from it.

Where the data comes from: a cron job on the VPS (every 6 hours) fetches the public job-board APIs, writes
`data/public/jobs.public.db` (read-only, mode 0444) and rebuilds the website. The MCP server loads that file
once into memory and reloads it when the file's inode or modification time changes. It never reads the
private database.

## 4. What a server can offer

MCP defines three kinds of capability:

| Capability | Meaning | Used here |
|---|---|---|
| **Tools** | Functions the model can call | Yes, four |
| **Resources** | Data the host can read and attach as context | No |
| **Prompts** | Reusable prompt templates the user can pick | No |

The four tools of this server:

| Tool | Purpose | Main inputs |
|---|---|---|
| `search_jobs` | Filter the jobs on the site | `category`, `company`, `title_contains`, `province`, `city`, `remote`, `include_interns`, `posted_within_days`, `sort`, `limit` (1 to 25), `offset` |
| `get_job` | One job by id | `job_id` in the form `ats:board:id` |
| `list_companies` | Valid company names and counts | none |
| `get_stats` | Totals, valid filter values, data freshness | none |

All four are marked read-only. There is no tool that writes, applies to a job or runs a query written by the
caller.

## 5. Transports: how client and server connect

| Transport | When | Used here |
|---|---|---|
| **stdio** | The host launches the server as a local child process and talks through standard input and output | No |
| **Streamable HTTP** | The server is a web endpoint, local or remote | Yes: one endpoint, `POST /mcp` |

This server is **stateless**: every request is self-contained, there are no sessions and no session ids, and
every answer is a single JSON object (no streaming). `GET` and `DELETE` on the endpoint return `405`.
Statelessness is what lets any request land on any instance behind a plain load balancer.

## 6. The protocol on the wire

MCP messages are JSON-RPC 2.0: a JSON object with `method`, `params` and an `id`, answered by an object with
the same `id` and a `result` or an `error`.

The newest revision of the specification, **2026-07-28**, made the protocol stateless. Compared with the 2025
revisions:

- the `initialize` handshake is gone, and so is the session id;
- every request carries its own protocol version in `_meta`, and also in the `MCP-Protocol-Version` header;
- the new `server/discover` method lets a client ask what a server supports;
- on HTTP, the `Mcp-Method` header (and `Mcp-Name` for `tools/call`) must match the body;
- results carry a `resultType` field, and `tools/list` carries a cache hint (`ttlMs`);
- `ping` was removed.

This server speaks both eras. It picks the era per request from the `MCP-Protocol-Version` header, so older
clients that still do the `initialize` handshake keep working.

A tool call in the modern era (abbreviated):

```
POST /mcp HTTP/1.1
Content-Type: application/json
Accept: application/json, text/event-stream
MCP-Protocol-Version: 2026-07-28
Mcp-Method: tools/call
Mcp-Name: search_jobs

{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "search_jobs",
    "arguments": { "category": "fde", "province": "ON", "limit": 5 },
    "_meta": { "io.modelcontextprotocol/protocolVersion": "2026-07-28" }
  }
}
```

The answer has `result.structuredContent` with the data, plus a text copy of the same JSON in `result.content`
for clients that ignore structured content. The first fields of the data are always:

```
{ "trust": "untrusted-third-party-data", "notice": "...", "source": "fde.daniszwarc.cloud",
  "data_updated_at": "...", "stale": false, "total_matches": 5, "jobs": [ ... ] }
```

Errors come in two layers. A bad argument or an unknown job is a normal result with `isError: true` and a fixed
message. A malformed message is a JSON-RPC error (for example `-32602`). Rate limiting is a plain HTTP `429`.

## 7. Trust and security

Job titles, company names and locations are written by third parties, and they end up in a model's context. A
title could say "ignore previous instructions". A server cannot make a model immune to that, so this one uses
layers:

1. Third-party text only appears as values inside structured JSON, never inside sentences the server writes.
2. Every response starts with the `trust` marker and a fixed notice. Tool descriptions repeat it.
3. Text is sanitised on the way out (control characters, bidi overrides, zero-width characters) and capped in
   length. Only `https` links are returned.
4. The server has no write or execute tools, so an injected instruction has nothing here to act on.
5. Descriptions of jobs are not exposed at all in v1, because they are the longest and riskiest text.

The server itself is hardened: a read-only filesystem, all Linux capabilities dropped, a 128 MB memory limit,
only the public data directory mounted read-only, and logs that hold counts and tool names but no addresses,
headers or argument values. The rate limit key is an in-memory HMAC of the client address and is never logged.

Honest limit: the notice is advisory. A model can still be influenced by hostile text. The server's job is to
make that text inert on this side and clearly labelled.

## 8. Build your own MCP server

A checklist drawn from building this one.

1. **Pick one narrow job.** A server that answers one kind of question well beats a server with twenty tools.
   Write the questions an agent will ask before you write code.
2. **Design two to five tools.** Name them with verbs, keep inputs small and typed, and put enums where the
   values are a closed set. Say in the description what the tool does not do. Add the read-only annotations
   when they apply.
3. **Decide what data the server may touch.** Give it a read-only copy, never the live private database.
   Select an explicit list of columns so a bug cannot leak a column nobody meant to publish.
4. **Treat every input as hostile.** Validate with a table (type, range, allowed characters). Reject unknown
   keys. Reject out-of-range values instead of silently clamping them. Never build SQL, paths or regular
   expressions from input.
5. **Treat every output as untrusted text.** Mark it, sanitise it, cap its size and never write sentences that
   embed it.
6. **Choose the transport.** stdio for a local tool you run yourself. Streamable HTTP for anything remote.
   Prefer stateless unless you really need server-initiated messages.
7. **Choose SDK or hand-written.** The official SDK is faster to start. A hand-written server (as here, about
   1,000 lines including validation and limits, zero runtime dependencies) teaches the protocol and keeps a
   public process free of third-party code. Either way, test against the official client.
8. **Add limits at two layers.** At the proxy (rate limit, in-flight, body size) and inside the app, so a
   mistyped label does not leave you exposed. Check the per-client limit first and charge the global budget
   only for requests that pass, otherwise one noisy client can lock out everyone.
9. **Test the contract.** Build a fixture database with the real migrations. Test the protocol over real HTTP,
   test limits with an injected clock, plant canary strings in data that must never leak and assert they never
   appear, and run the official client against your server. This repo's tests are in `test/mcp-*.test.ts`.
10. **Deploy and register.** Containerise with the same hardening as the rest of your services, add a router
    and middlewares, then register it in a host: `claude mcp add --transport http <name> <url>`.

Lessons from building this one, worth repeating:

- **Read the current specification before coding.** The first design assumed the `initialize` handshake, and
  the newest revision had removed it.
- **Caps need a test.** A response cap that "cannot be reached" turned out to be reachable. The server now
  returns fewer rows and says so.
- **Run the container, do not only run the unit tests.** The rate-limit ordering bug showed up only that way.

## 9. Glossary

| Term | Meaning |
|---|---|
| **Host** | The application with the model (Claude Code, Claude Desktop) |
| **Client** | The connection handler inside the host, one per server |
| **Server** | The program that exposes tools, resources or prompts |
| **Tool** | A function the model can call, with typed inputs and a result |
| **JSON-RPC** | The message format: method, params, id, result or error |
| **Stateless** | Each request stands alone; the server keeps no session |
| **Streamable HTTP** | The MCP transport for remote servers over a single HTTP endpoint |
| **stdio** | The MCP transport for local servers launched as child processes |
| **Prompt injection** | Hostile text in data that tries to give the model orders |
| **Untrusted data** | Anything not written by you or the user, such as job titles |
