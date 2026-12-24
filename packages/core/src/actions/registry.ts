import type { Playbook } from "../sdk.js";
import { CTF_PLAYBOOK } from "./ctf.js";
import { PENTEST_PLAYBOOK } from "./pentest.js";
import { ARTEX_PLAYBOOK } from "./artex.js";

/** Playbook key -> Playbook. The key is stored on an engagement to pick its loop. */
export const PLAYBOOKS: Record<string, Playbook> = {
  ctf: CTF_PLAYBOOK,
  pentest: PENTEST_PLAYBOOK,
  artex: ARTEX_PLAYBOOK,
};

/** Default playbook key when an engagement names none. */
export const DEFAULT_PLAYBOOK_KEY = "ctf";

/** Resolve a playbook by key, falling back to the default. */
export function getPlaybook(key?: string | null): Playbook {
  return (key ? PLAYBOOKS[key] : undefined) ?? PLAYBOOKS[DEFAULT_PLAYBOOK_KEY];
}
