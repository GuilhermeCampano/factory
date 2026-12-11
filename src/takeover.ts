// Taking a card's agent session over in Claude Code: the command for each agent that has one, and whether it can be
// taken now. Pure: views.ts passes what the crew is doing and whether the worktree is still there.
import { CREW, type AgentName } from './types.js';

/** One word for the shell, in single quotes when it needs them. */
export const shellWord = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

export interface TakeOver {
  agent: AgentName;
  session: string;
  /** `cd <worktree> && claude --resume <session>`: the session's own folder, or `claude --resume` finds nothing. */
  command: string;
  /** Why it can't be taken over now, or null. */
  blocked: 'running' | 'gone' | null;
}

/**
 * Each agent's session on the card, in the crew's order. One the agent is working in is `running`: two writers on one
 * session would interleave, so the owner pauses the card first. Once the worktree is removed (after a merge) the
 * session can't be resumed from it: `gone`.
 */
export function takeOvers(
  card: { worktree: string; sessions: Partial<Record<AgentName, string>> },
  running: (agent: AgentName) => boolean,
  worktreeExists: boolean,
): TakeOver[] {
  return CREW.flatMap((agent) => {
    const session = card.sessions[agent];
    if (!session) return [];
    return [
      {
        agent,
        session,
        command: `cd ${shellWord(card.worktree)} && claude --resume ${shellWord(session)}`,
        blocked: running(agent) ? 'running' : worktreeExists ? null : 'gone',
      },
    ];
  });
}
