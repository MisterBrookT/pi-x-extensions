import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { RoleStore, type Entry, type Ref } from "../../model-roles/store.ts";

export const roleModelsEnabled = () => process.env.PHI_ROLE_MODELS_ENABLE === "1";
export const ROLE_ELIGIBILITY = "pi-x:role-eligibility";
export type RoleEligibility = { available?: (entry: Ref) => boolean };
export type RoleTable = Record<string, Entry[]>;

/** Read the public store afresh. An invalid file supplies no routing decisions. */
export function readRoleModels(): { table: RoleTable; error?: string } {
  try { return { table: new RoleStore(getAgentDir()).read() }; }
  catch (error) { return { table: {}, error: (error as Error).message }; }
}

export function roleList(role: string): Entry[] | undefined {
  const { table } = readRoleModels();
  return Object.hasOwn(table, role) ? table[role] : undefined;
}

/** Available is already intersected with the caller's native model scope. */
export function pickForRole(role: string, available: readonly Ref[], eligible: (model: Ref) => boolean = () => true): Entry | undefined {
  return roleList(role)?.find(model => available.some(ref => ref.provider === model.provider && ref.id === model.id) && eligible(model));
}

export const launchModelPinned = (argv: readonly string[] = process.argv): boolean => argv.some(a => a === "--model" || a.startsWith("--model="));
