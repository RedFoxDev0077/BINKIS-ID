import { describe, it, expect } from 'vitest';
import { confirmationGate } from '../../scripts/lib/confirmation.ts';

/**
 * The generator asks "Proceed? [y/N]" before it writes anything, because the
 * step it guards is irreversible: it mints real serials, real QR tokens and
 * real claim codes, and it moves the run size that every passport in the
 * edition prints after the slash.
 *
 * The guard used to read:
 *
 *     if (!args.yes && process.stdin.isTTY) { ... }
 *
 * which is backwards in the one case that matters. Over SSH, in a cron job or
 * in CI there is no terminal, so `isTTY` is false, the whole branch is skipped
 * and the batch is minted with no confirmation at all. The protection existed
 * exactly where a human was watching and vanished exactly where nobody was.
 *
 * Running unattended is legitimate - that is what --yes is for - but it has to
 * be asked for out loud. An operator who omits --yes over SSH believes they are
 * getting a prompt, and silence is the worst possible answer.
 */
describe('confirmation gate', () => {
  it('prompts when a human is at a terminal and has not pre-approved', () => {
    expect(confirmationGate({ yes: false, interactive: true })).toEqual({ action: 'prompt' });
  });

  it('proceeds when --yes is given at a terminal', () => {
    expect(confirmationGate({ yes: true, interactive: true })).toEqual({ action: 'proceed' });
  });

  it('proceeds unattended when --yes is given, which is what it is for', () => {
    expect(confirmationGate({ yes: true, interactive: false })).toEqual({ action: 'proceed' });
  });

  it('REFUSES unattended without --yes, rather than silently minting', () => {
    const gate = confirmationGate({ yes: false, interactive: false });
    expect(gate.action).toBe('refuse');
    if (gate.action !== 'refuse') throw new Error('unreachable');
    // The message has to name the flag, because the operator who hits this is
    // mid-deploy and reading one line.
    expect(gate.reason).toContain('--yes');
  });

  it('never silently proceeds: every unattended path is explicit', () => {
    for (const yes of [true, false]) {
      const gate = confirmationGate({ yes, interactive: false });
      expect(['proceed', 'refuse']).toContain(gate.action);
      // 'prompt' with no terminal would hang forever waiting on stdin.
      expect(gate.action).not.toBe('prompt');
    }
  });
});
