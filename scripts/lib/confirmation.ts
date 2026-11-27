/**
 * Whether an irreversible script may run.
 *
 * Pulled out of generate-batch.ts so it can be tested, because the bug it
 * fixes was invisible by inspection: the old guard read
 *
 *     if (!args.yes && process.stdin.isTTY)
 *
 * and a reader's eye slides straight past it. The `isTTY` looks like a
 * sensible "can we even prompt here?" check. It is, and that is the problem:
 * when the answer is no, the original code skipped the confirmation and went
 * ahead anyway. The guard protected the terminal, where a human was watching,
 * and stood aside over SSH, in cron and in CI, where nobody was.
 *
 * Three states, and the third is the one that matters:
 *
 *   proceed  --yes was given. Unattended runs are legitimate and this is how
 *            you ask for one.
 *   prompt   A terminal is attached and nobody pre-approved. Ask.
 *   refuse   No terminal and no --yes. Stop. Do not prompt, because there is
 *            no one to answer and the process would hang on stdin; do not
 *            proceed, because the operator who omitted --yes was expecting to
 *            be asked.
 */

export type ConfirmationGate =
  | { action: 'proceed' }
  | { action: 'prompt' }
  | { action: 'refuse'; reason: string };

export interface ConfirmationInput {
  /** The --yes / -y flag: the operator pre-approved this run. */
  yes: boolean;
  /** Whether stdin is a terminal, i.e. whether anyone can answer a prompt. */
  interactive: boolean;
}

export function confirmationGate({ yes, interactive }: ConfirmationInput): ConfirmationGate {
  if (yes) return { action: 'proceed' };
  if (interactive) return { action: 'prompt' };
  return {
    action: 'refuse',
    reason:
      'Refusing to run unattended. There is no terminal to confirm on, and this ' +
      'step mints serials, tokens and claim codes that cannot be regenerated. ' +
      'Re-run with --yes if an unattended run is what you intended.',
  };
}
