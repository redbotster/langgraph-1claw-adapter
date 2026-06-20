import { tool } from "@langchain/core/tools";
import type { StructuredToolInterface } from "@langchain/core/tools";
import type { ZodTypeAny } from "zod";
import type { OneClawVault, SecretRef } from "./vault.js";
import type { ResolvedSecrets } from "./secrets.js";

/** Thrown when a tool call is rejected by its local policy before any
 *  credential is resolved. Deny-by-default: if `check` does not return
 *  `true`, the call is denied and no secret is ever fetched. */
export class PolicyDeniedError extends Error {
  readonly toolName: string;
  constructor(toolName: string, reason: string) {
    super(`policy denied call to tool "${toolName}": ${reason}`);
    this.name = "PolicyDeniedError";
    this.toolName = toolName;
  }
}

/**
 * A per-call policy check. Runs *before* any credential is resolved, so a
 * denied call never touches the vault. Return `true` to allow, or a string
 * (the denial reason) / `false` to deny.
 *
 * Note: this is a client-side guardrail that complements — it does not
 * replace — the server-side access policies enforced by the 1Claw vault on
 * the agent identity.
 */
export type ToolPolicy<Input> = (input: Input) => boolean | string;

export interface VaultBackedToolConfig<Input> {
  name: string;
  description: string;
  /** Zod schema for the tool input (LangGraph/LangChain tool contract). */
  schema: ZodTypeAny;
  vault: OneClawVault;
  /** Declared credential handles — the only secrets this tool can ever see. */
  refs: SecretRef[];
  /** Optional deny-by-default policy gate, evaluated before resolving secrets. */
  policy?: ToolPolicy<Input>;
  /** The actual call. Receives the validated input and freshly resolved secrets. */
  execute: (input: Input, secrets: ResolvedSecrets) => Promise<unknown> | unknown;
}

/**
 * Build a LangChain/LangGraph `StructuredTool` whose credentials are resolved
 * just-in-time from the 1Claw vault and whose calls are policy-checked. Drop
 * the returned tool into a LangGraph `ToolNode`, or bind it to a model.
 *
 * The agent only ever sees the tool surface — never the credential, and never
 * an endpoint or capability the policy denies.
 */
export function createVaultToolNode<Input = Record<string, unknown>>(
  config: VaultBackedToolConfig<Input>,
): StructuredToolInterface {
  return tool(
    async (input: Input): Promise<string> => {
      if (config.policy) {
        const verdict = config.policy(input);
        if (verdict !== true) {
          throw new PolicyDeniedError(
            config.name,
            typeof verdict === "string" ? verdict : "policy returned false",
          );
        }
      }

      const entries = await Promise.all(
        config.refs.map(
          async (r) =>
            [
              r.ref,
              await config.vault.resolve(r, `tool "${config.name}" resolving "${r.ref}"`),
            ] as const,
        ),
      );
      const secrets: ResolvedSecrets = Object.freeze(Object.fromEntries(entries));

      try {
        const out = await config.execute(input, secrets);
        return typeof out === "string" ? out : JSON.stringify(out);
      } finally {
        for (const k of Object.keys(secrets)) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          delete (secrets as any)[k];
        }
      }
    },
    {
      name: config.name,
      description: config.description,
      schema: config.schema,
    },
  ) as StructuredToolInterface;
}
