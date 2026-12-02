# Contributing

Thanks for helping. This project is small on purpose: a read-only Canvas server that is good at one job, telling a student what is due, when, and what to do. Changes that sharpen that job are very welcome.

## Getting set up

You need Node 20 or newer.

```bash
git clone https://github.com/bwierzbo/canvas-claude-connector.git
cd canvas-claude-connector
npm install
npm test
```

To try your changes against your own Canvas, copy `.env.example` to `.env`, fill it in, and run:

```bash
node --env-file=.env --import tsx src/stdio.ts        # stdio
node --env-file=.env --import tsx src/node-http.ts    # HTTP on http://127.0.0.1:3000/mcp
```

The [MCP Inspector](https://github.com/modelcontextprotocol/inspector) is the quickest way to poke at tools by hand: `npx @modelcontextprotocol/inspector node dist/stdio.js` after `npm run build`.

## Before you open a pull request

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run check:worker   # the Workers entry must bundle without Node built-ins
```

CI runs the same commands on Node 20, 22 and 24.

## How the code is laid out

| Path | What lives there |
|---|---|
| `src/canvas/client.ts` | The only code that talks to Canvas: auth header, pagination, rate limiting, retries |
| `src/canvas/errors.ts` | Turns Canvas failures into messages a student can act on |
| `src/canvas/auth.ts` | `CanvasAuth` interface (personal token today, OAuth later) |
| `src/tools/*.ts` | One plain function per tool: `(ctx, args) => { data, markdown? }` |
| `src/server.ts` | Tool names, descriptions and input schemas; nothing transport-specific |
| `src/http.ts` | Web-standard `Request`/`Response` handler shared by Node, Vercel and Workers |
| `src/stdio.ts`, `src/node-http.ts`, `src/worker.ts`, `api/mcp.ts` | Thin entry points |
| `src/html.ts`, `src/dates.ts` | HTML to markdown, time zones, date-phrase extraction |
| `test/fixtures.ts` | A small fake school used by the tool tests |

## Ground rules

- **Read-only.** v1 only sends `GET` requests to Canvas, and a test enforces it. Proposals for write tools (submitting, messaging) need an issue and a discussion first.
- **Never expose the token.** Do not log it, return it, or put it in an error. Diagnostics go to stderr only, because stdout carries the MCP protocol in stdio mode (ESLint blocks `console.log`).
- **No real network or real data in tests.** Use `mockCanvas` / `school()` from `test/`. Never commit a real token, course content or student names; invent fixtures.
- **Stay portable.** Code under `src/` other than `stdio.ts` and `node-http.ts` must run on Cloudflare Workers, so no `node:` imports there.
- **Errors are for students.** When Canvas fails, say what happened and what the person can do about it.
- **Dates are `{ utc, local }`.** Use `when()` from `src/dates.ts` so every tool reports time the same way.

## Adding or changing a tool

1. Write the function in `src/tools/`, taking a `ToolContext` and returning `{ data, markdown? }`.
2. Register it in `src/server.ts`. The description is what Claude reads to decide when to call it, so say when to use it, not only what it does.
3. Add routes to `test/fixtures.ts` if needed and cover the behaviour in `test/`.
4. Update the tool table in `README.md` and the expected tool list in `test/server.test.ts`.

Canvas behaves differently between schools (features turned off, older versions, odd permissions). If you hit a quirk, a test that reproduces the response shape is the most useful contribution of all.

## Reporting bugs

Open an issue with what you asked Claude, which tool was called, and the error text. Please remove anything personal first. Never paste your access token; if one leaks, delete it in Canvas under Account > Settings > Approved Integrations.

## Security issues

Please do not file public issues for vulnerabilities. Use GitHub's "Report a vulnerability" button on the repository's Security tab.
