// Account records belong to the selected Pi profile, not a process-wide host.
import { nativeStore } from "./native-store.ts";

export interface AccountEntry {
 id: string;
 label: string;
 email?: string;
 provider?: "claude" | "codex";
 configDir?: string;
 dir?: string;
 disabled?: boolean;
}

export const {
 dir: dataDir, kvGet, kvSet, kvUpdate, logAdd, logRead,
 accounts: readAccounts, routing: readRouting,
} = nativeStore;
