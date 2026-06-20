import type { OneClawVault, SecretRef } from "./vault.js";

/**
 * The set of plaintext secrets made available to a node's execution scope,
 * keyed by the declared ref name (the handle). This object lives only for
 * the duration of one node invocation and is never written into graph state.
 */
export type ResolvedSecrets = Readonly<Record<string, string>>;

/**
 * A node function whose execution context has secrets bound into it.
 *
 * @typeParam State - the LangGraph state shape the node reads/updates.
 * @typeParam Update - the partial state update the node returns.
 */
export type SecretAwareNode<State, Update> = (
  state: State,
  secrets: ResolvedSecrets,
) => Promise<Update> | Update;

/**
 * Wrap a secret-aware node into a plain LangGraph node function. The declared
 * {@link SecretRef refs} — and only those refs — are resolved just-in-time
 * from the vault each time the node runs, passed into the node body, and then
 * dropped. Nothing is cached between invocations and nothing is logged.
 *
 * This is the deny-by-default boundary: a node can only ever see the secrets
 * whose handles were declared here at graph-build time.
 *
 * @example
 * ```ts
 * const callApi = bindSecrets(
 *   vault,
 *   [{ ref: "weather", vaultId: VAULT_ID, key: "weather/api-key" }],
 *   async (state, secrets) => {
 *     const res = await fetch(url, {
 *       headers: { authorization: `Bearer ${secrets.weather}` },
 *     });
 *     return { result: await res.json() };
 *   },
 * );
 * graph.addNode("call_api", callApi);
 * ```
 */
export function bindSecrets<State, Update>(
  vault: OneClawVault,
  refs: SecretRef[],
  node: SecretAwareNode<State, Update>,
  options?: { reason?: string },
): (state: State) => Promise<Update> {
  // Reject duplicate handles early — silent overwrite would be a footgun.
  const seen = new Set<string>();
  for (const r of refs) {
    if (seen.has(r.ref)) {
      throw new Error(`duplicate secret ref handle "${r.ref}" in bindSecrets`);
    }
    seen.add(r.ref);
  }

  return async (state: State): Promise<Update> => {
    const entries = await Promise.all(
      refs.map(async (r) => [r.ref, await vault.resolve(r, options?.reason)] as const),
    );
    // Frozen so a node body cannot accidentally mutate the secret scope.
    const secrets: ResolvedSecrets = Object.freeze(Object.fromEntries(entries));
    try {
      return await node(state, secrets);
    } finally {
      // Best-effort scrub: drop references so plaintext is eligible for GC
      // as soon as the node returns. (JS strings are immutable, so this is
      // a hygiene measure, not a guarantee of memory zeroing.)
      for (const k of Object.keys(secrets)) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        delete (secrets as any)[k];
      }
    }
  };
}
