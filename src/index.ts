/**
 * langgraph-1claw-adapter
 *
 * Vault-backed credential resolution and policy-checked tool nodes for
 * LangGraph agents. The agent graph holds only opaque secret *handles*;
 * plaintext credentials are fetched just-in-time from the 1Claw vault when a
 * node runs, scoped to exactly the declared refs, and never logged or written
 * into graph state.
 *
 * @see https://1claw.xyz/for-ai
 */

export {
  OneClawVault,
  VaultResolutionError,
  type SecretRef,
  type VaultConfig,
} from "./vault.js";

export {
  bindSecrets,
  type ResolvedSecrets,
  type SecretAwareNode,
} from "./secrets.js";

export {
  createVaultToolNode,
  PolicyDeniedError,
  type ToolPolicy,
  type VaultBackedToolConfig,
} from "./tool-node.js";
