import type { AgentView } from '@landhub/shared';
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { NOBODY, type LooseLook } from '../characters/faces';
import { useLoad } from '../ui/hooks';
import { api } from './api';
import { useSession } from './session';

export interface AgentRef {
  id: string;
  name: string;
  description: string;
  look: LooseLook;
}
interface Agents {
  agents: AgentView[] | undefined;
  error: string;
  reload: () => void;
  /** Anyone named in a log, even an agent that has since been deleted. */
  agentOf: (id: string | undefined) => AgentRef;
}
const Context = createContext<Agents | undefined>(undefined);
export const useAgents = () => {
  const c = useContext(Context);
  if (!c) throw new Error('useAgents needs AgentsProvider');
  return c;
};

export function AgentsProvider({ children }: { children: ReactNode }) {
  const { me } = useSession();
  const { data, error, reload } = useLoad(
    api.agents,
    me === undefined ? null : (me?.id ?? 'nobody'),
  );
  const value = useMemo<Agents>(() => {
    const byId = new Map(data?.map((a) => [a.id, a]));
    return {
      agents: data,
      error,
      reload,
      agentOf: (id) =>
        byId.get(id ?? '') ?? {
          id: id ?? '',
          name: id || 'Unknown agent',
          description: '',
          look: NOBODY,
        },
    };
  }, [data, error, reload]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
