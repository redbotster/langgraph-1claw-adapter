/**
 * Minimal LangGraph graph with one vault-backed tool node.
 *
 * The graph has a single node, "fetch_weather", that calls an external
 * weather API. The API key is NEVER in the agent process as a literal — it
 * is resolved just-in-time from the 1Claw vault when the node runs, scoped
 * to exactly the one declared ref, and dropped immediately after.
 *
 * Run (after `npm install` and providing real env values):
 *   ONECLAW_API_KEY=ocv_... ONECLAW_VAULT_ID=... \
 *   node --loader ts-node/esm examples/weather_graph.ts "London"
 */

import { z } from "zod";
import { Annotation, StateGraph } from "@langchain/langgraph";
import { OneClawVault, createVaultToolNode } from "../src/index.js";

const BASE_URL = process.env.ONECLAW_BASE_URL ?? "https://api.1claw.xyz";
const API_KEY = process.env.ONECLAW_API_KEY ?? "ocv_example_agent_key";
const VAULT_ID = process.env.ONECLAW_VAULT_ID ?? "vault_example";

// 1) Thin vault client. Prefer an *agent* key whose 1Claw access policy is
//    scoped to exactly the secret paths this graph is allowed to read.
const vault = new OneClawVault({ baseUrl: BASE_URL, apiKey: API_KEY });

// 2) A policy-checked, vault-backed tool. The agent sees only the tool
//    surface — never the API key, and never a city outside the allowlist.
const weatherTool = createVaultToolNode<{ city: string }>({
  name: "fetch_weather",
  description: "Look up the current weather for a city.",
  schema: z.object({ city: z.string().describe("City name, e.g. 'London'") }),
  vault,
  refs: [{ ref: "weather", vaultId: VAULT_ID, key: "weather/api-key" }],
  // Deny-by-default gate, evaluated BEFORE any credential is resolved.
  policy: (input) =>
    /^[a-zA-Z .'-]{1,64}$/.test(input.city) ? true : "city contains disallowed characters",
  execute: async ({ city }, secrets) => {
    const url = new URL("https://api.weather.example/v1/current");
    url.searchParams.set("q", city);
    const res = await fetch(url, {
      headers: { authorization: `Bearer ${secrets.weather}` },
    });
    if (!res.ok) throw new Error(`weather API ${res.status}`);
    return res.json();
  },
});

// 3) A minimal stateful graph with one tool node.
const GraphState = Annotation.Root({
  city: Annotation<string>(),
  weather: Annotation<string>(),
});

const graph = new StateGraph(GraphState)
  .addNode("fetch_weather", async (state) => {
    // Invoke the vault-backed tool. Secrets are resolved inside this call.
    const result = await weatherTool.invoke({ city: state.city });
    return { weather: result };
  })
  .addEdge("__start__", "fetch_weather")
  .addEdge("fetch_weather", "__end__")
  .compile();

async function main(): Promise<void> {
  const city = process.argv[2] ?? "London";
  const out = await graph.invoke({ city });
  // Note: we print the API response, never the credential.
  console.log(`weather for ${city}:`, out.weather);
}

main().catch((err) => {
  console.error("graph failed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
