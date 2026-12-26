/** Where a run is. The names follow the design's state table. */
export const RUN_STATES = ['queued', 'working', 'input_required', 'auth_required', 'completed', 'failed', 'refused', 'cancelled'] as const;
export type RunState = (typeof RUN_STATES)[number];
export const FINAL_STATES: readonly RunState[] = ['completed', 'failed', 'refused', 'cancelled'];
export const isFinal = (s: RunState) => FINAL_STATES.includes(s);

/** What started a run. */
export type RunSource = 'console' | 'mcp' | 'hook' | 'test' | 'handoff';

export type ArtifactBlock =
  | { p: string }
  | { h: string }
  | { msg: { from: string; where: string; text: string } }
  | { table: { head: string[]; rows: string[][] } };

export interface Artifact {
  title: string;
  /** The agent that made it. */
  by: string;
  blocks: ArtifactBlock[];
}

export interface HelperOption {
  /** An agent id, `self` or `stop`. */
  id: string;
  pick?: boolean;
  why?: string;
}

/**
 * A run's log, which every screen of the back office is drawn from. `task` joins what happened inside a handoff: its value
 * is the helper's run id.
 */
export type RunEventBody =
  | { k: 'trigger'; src: 'chat' | 'bell' | 'code' | 'flask' | 'plug' | 'person'; from: string; where: string; text: string }
  | { k: 'match'; endpoint: string; name: string; when: string }
  | { k: 'decide'; agent: string; options: HelperOption[] }
  | { k: 'handoff'; task: string; from: string; to: string; text: string; scope: string }
  | { k: 'work'; agent: string; text: string; out?: string; task?: string }
  | { k: 'return'; task: string; from: string; to: string; text: string; art?: Artifact }
  | { k: 'result'; agent: string; text: string; art?: Artifact; task?: string }
  | { k: 'refuse'; by: string; agent?: string; text: string; task?: string }
  | { k: 'ask'; agent: string; approval: string; kind: 'approval' | 'question' | 'connect'; what: string; why?: string; preview?: string; provider?: string; task?: string }
  | { k: 'answer'; by: string; approval?: string; yes?: boolean; text?: string; retry?: boolean; task?: string }
  | { k: 'act'; agent: string; text: string; task?: string }
  | { k: 'error'; agent?: string; text: string; task?: string }
  | { k: 'end'; status: 'done' | 'failed' | 'refused' | 'cancelled'; text: string };

export type RunEvent = RunEventBody & { seq: number; t: string };

/** The word a person sees for a run's state. */
export type RunStatusWord = 'done' | 'needs' | 'failed' | 'refused' | 'running';
export const STATUS_LABEL: Record<RunStatusWord, string> = {
  done: 'Done',
  needs: 'Needs you',
  failed: 'Failed',
  refused: 'Held back',
  running: 'Working',
};
export function statusWord(state: RunState): RunStatusWord {
  switch (state) {
    case 'completed':
      return 'done';
    case 'input_required':
    case 'auth_required':
      return 'needs';
    case 'failed':
      return 'failed';
    case 'refused':
    case 'cancelled':
      return 'refused';
    default:
      return 'running';
  }
}
