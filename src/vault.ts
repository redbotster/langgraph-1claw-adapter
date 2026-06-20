import { createClient, type OneclawClient } from "@1claw/sdk";

/**
 * A single declared credential reference. The agent graph only ever holds
 * the *handle* (the `ref` name) — never the plaintext. Plaintext is fetched
 * just-in-time from the 1Claw vault at the moment a node runs, and is never
 * persisted into graph state or logs.
 */
export interface SecretRef {
  /** Logical name the tool/node uses to look up its secret (the handle). */
  ref: string;
  /** The 1Claw vault ID that holds the secret. */
  vaultId: string;
  /** The secret path/key inside the vault. */
  key: string;
}

/** Configuration for a {@link OneClawVault}. */
export interface VaultConfig {
  /** Base URL for the 1Claw API (e.g. "https://api.1claw.xyz"). */
  baseUrl: string;
  /**
   * Agent or user API key (e.g. "ocv_..."). Exchanged for a short-lived
   * JWT by the SDK on first request. Prefer an *agent* key scoped by an
   * access policy to exactly the secret paths this graph is allowed to read.
   */
  apiKey?: string;
  /** Pre-existing Bearer token (agent/user JWT), if you manage auth yourself. */
  token?: string;
  /** Optional agent ID to pair with an agent `apiKey`. */
  agentId?: string;
}

/**
 * Thin wrapper over the `@1claw/sdk` client, narrowed to exactly what a
 * LangGraph adapter needs: resolve a declared secret reference to its
 * plaintext value, just-in-time.
 *
 * Deny-by-default is enforced two ways:
 *  1. The graph builder only declares the refs it needs (see
 *     {@link bindSecrets}), so nothing else is resolvable through this wrapper.
 *  2. The 1Claw vault itself enforces server-side access policies on the
 *     agent identity — a missing policy yields a denied read, not a leak.
 */
export class OneClawVault {
  private readonly client: OneclawClient;

  constructor(config: VaultConfig | { client: OneclawClient }) {
    if ("client" in config) {
      this.client = config.client;
    } else {
      this.client = createClient({
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        token: config.token,
        agentId: config.agentId,
      });
    }
  }

  /**
   * Wrap an already-constructed SDK client (useful for tests, custom auth,
   * x402 signers, DPoP, or plugin registries).
   */
  static fromClient(client: OneclawClient): OneClawVault {
    return new OneClawVault({ client });
  }

  /**
   * Resolve a declared {@link SecretRef} to its plaintext value, fresh from
   * the vault. Never cached, never logged. The optional `reason` is written
   * to the 1Claw audit trail so every credential read is attributable.
   *
   * @throws {VaultResolutionError} if the vault denies, the secret is
   *   missing, or no value is returned.
   */
  async resolve(ref: SecretRef, reason?: string): Promise<string> {
    const resp = await this.client.secrets.get(ref.vaultId, ref.key, {
      reason: reason ?? `langgraph node resolving ref "${ref.ref}"`,
    });

    if (resp.error) {
      throw new VaultResolutionError(ref, resp.error.message, resp.error.type);
    }
    const value = resp.data?.value;
    if (typeof value !== "string" || value.length === 0) {
      throw new VaultResolutionError(ref, "vault returned no secret value");
    }
    return value;
  }
}

/**
 * Raised when a declared secret cannot be resolved from the vault. The error
 * message intentionally references the *handle* and vault path only — never
 * the secret value.
 */
export class VaultResolutionError extends Error {
  readonly ref: string;
  readonly vaultId: string;
  readonly key: string;
  readonly vaultErrorType?: string;

  constructor(ref: SecretRef, message: string, vaultErrorType?: string) {
    super(`could not resolve secret "${ref.ref}" (${ref.vaultId}/${ref.key}): ${message}`);
    this.name = "VaultResolutionError";
    this.ref = ref.ref;
    this.vaultId = ref.vaultId;
    this.key = ref.key;
    this.vaultErrorType = vaultErrorType;
  }
}
