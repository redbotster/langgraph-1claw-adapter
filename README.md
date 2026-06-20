# langgraph-1claw-adapter

**Vault-backed credential resolution and policy-checked tool nodes for LangGraph agents.**

> Status: **alpha / reference implementation.** Interfaces will change. Production users should pin a specific version.

## What this is

LangGraph builds stateful, multi-step agent graphs. Those graphs call tools, and most tools take an API key directly. In production that means:

- The agent process holds long-lived credentials in memory for the whole run
- A compromised node (prompt injection, a bad tool arg, or just a bug) can use those credentials for *anything* they are scoped to
- The credential leaks into graph state, checkpoints, and logs
- There is no per-call policy check and no fast revocation short of rotating the key

This adapter is the LangGraph-side glue for [1Claw](https://1claw.xyz/for-ai). Your graph never holds the credential — it holds an opaque **handle** (a declared `ref`). When a node actually runs, the adapter resolves that handle to a fresh plaintext value from the 1Claw vault, hands it to the node body for the duration of the call, and drops it. Nothing is cached between invocations, nothing is written into graph state, and nothing is logged.

```
+-----------------+  declared ref (handle)   +----------------+
| LangGraph node  | -----------------------> | 1Claw vault    |
| (holds handle)  | <----------------------- | (holds secret) |
+-----------------+   plaintext, just-in-time +----------------+
        |                                       ^
        | call upstream API with secret          | server-side access policy
        v                                       | + audit trail (reason)
   +-----------+
   | Upstream  |
   |   API     |
   +-----------+
```

The graph never reads the credential at rest. Deny-by-default applies twice: a node can only see the handles you declared at build time, and the 1Claw vault enforces a server-side access policy on the agent identity on top of that.

## Why LangGraph (not just LangChain)

This is distinct from [`langchain-1claw-adapter`](https://github.com/1clawAI/langchain-1claw-adapter). LangChain wraps a single `Tool`. LangGraph is a stateful **graph** of nodes, so the boundary is the *node execution context*: this package binds secrets into a node just-in-time (`bindSecrets`) and also gives you policy-checked tools you can drop straight into a `ToolNode` (`createVaultToolNode`). Secrets stay out of the persisted graph state and checkpointer.

## Install

```bash
npm install langgraph-1claw-adapter @1claw/sdk @langchain/langgraph @langchain/core
```

(Not yet on npm — install from git and pin a commit until first release.)

## Usage

### A policy-checked, vault-backed tool node

```ts
import { z } from "zod";
import { OneClawVault, createVaultToolNode } from "langgraph-1claw-adapter";

// Prefer an *agent* key (ocv_...) whose 1Claw access policy is scoped to
// exactly the secret paths this graph is allowed to read.
const vault = new OneClawVault({
  baseUrl: "https://api.1claw.xyz",
  apiKey: process.env.ONECLAW_API_KEY,
});

const weatherTool = createVaultToolNode<{ city: string }>({
  name: "fetch_weather",
  description: "Look up the current weather for a city.",
  schema: z.object({ city: z.string() }),
  vault,
  // Declared handles — the ONLY secrets this tool can ever resolve.
  refs: [{ ref: "weather", vaultId: process.env.ONECLAW_VAULT_ID!, key: "weather/api-key" }],
  // Deny-by-default gate, run BEFORE any credential is resolved.
  policy: (input) => (/^[a-zA-Z .'-]{1,64}$/.test(input.city) ? true : "bad city"),
  execute: async ({ city }, secrets) => {
    const res = await fetch(`https://api.weather.example/v1/current?q=${city}`, {
      headers: { authorization: `Bearer ${secrets.weather}` },
    });
    return res.json();
  },
});

// Drop into a LangGraph ToolNode, or invoke directly from a node.
```

### Binding secrets into a raw node

If you write node functions by hand instead of using tools:

```ts
import { bindSecrets } from "langgraph-1claw-adapter";

const callApi = bindSecrets(
  vault,
  [{ ref: "stripe", vaultId: VAULT_ID, key: "billing/stripe-key" }],
  async (state, secrets) => {
    // `secrets.stripe` is live only for this call.
    const charge = await stripeCharge(state.amount, secrets.stripe);
    return { chargeId: charge.id };
  },
);

graph.addNode("charge", callApi);
```

See [`examples/weather_graph.ts`](./examples/weather_graph.ts) for a complete one-node graph.

## What happens on a tool call

1. The policy gate runs against the validated input. If it does not return `true`, the call is denied with a `PolicyDeniedError` and **no credential is fetched.**
2. Each declared `ref` is resolved with `secrets.get(vaultId, key, { reason })` — the `reason` lands in the 1Claw audit trail, so every read is attributable.
3. The node/tool body runs with a frozen, in-scope `secrets` object.
4. On return (or throw), the secret references are dropped so plaintext is eligible for GC immediately.

## Security notes

- **Handles, not secrets.** Graph state, checkpoints, and serialized messages only ever contain the `ref` name and vault path — never the plaintext.
- **Just-in-time, never cached.** Every node invocation re-resolves from the vault. Revoke or rotate at the vault and the next call reflects it — no agent restart, no key redeploy.
- **Deny-by-default, twice.** A node can only resolve the handles declared at build time, and the 1Claw vault enforces a server-side access policy on the agent identity. A missing policy is a denied read, not a leak.
- **Never logged.** Errors reference the handle and vault path only. Do not `console.log` the resolved `secrets` object — it is frozen, not unreadable.
- **JS string caveat.** JS strings are immutable, so the post-call scrub drops references but cannot zero memory. Treat process memory as in scope for your threat model; pair with a scoped agent key and short token lifetimes.
- **Use a scoped agent key.** Authenticate with an agent key (`ocv_...`) bound by a 1Claw access policy to just the paths this graph needs — not a broad user key.

## API

- `OneClawVault` — thin wrapper over `@1claw/sdk`; `resolve(ref, reason?)` fetches one declared secret just-in-time.
- `createVaultToolNode(config)` — a LangChain/LangGraph `StructuredTool` with a deny-by-default policy gate and vault-resolved secrets. Drop into a `ToolNode`.
- `bindSecrets(vault, refs, node, opts?)` — wrap a raw node function so its declared secrets are bound into its execution context just-in-time.
- `SecretRef` — `{ ref, vaultId, key }`: the handle the graph holds.
- `PolicyDeniedError`, `VaultResolutionError` — structured failures.

## Links

- 1Claw for AI agents: https://1claw.xyz/for-ai
- 1Claw: https://1claw.xyz
- TypeScript SDK: https://github.com/1clawAI/1claw-sdk (`@1claw/sdk`)
- LangChain sibling adapter: https://github.com/1clawAI/langchain-1claw-adapter
- [@1clawAI on X](https://x.com/1clawAI)

## License

MIT — see [LICENSE](./LICENSE). Copyright (c) 2026 1Claw.
