import { useCallback, useEffect, useState } from 'react';
import { MessageCircle, ShieldCheck, Ticket as TicketIcon, Users } from 'lucide-react';
import { BoneRows } from './Skeleton';
import { api } from '../api';

interface ProjectTeammate {
  username: string;
  display_name: string;
  role: 'admin' | 'agent';
  away?: boolean;
  avatar_url?: string | null;
  open_chats: number;
  open_tickets: number;
}

export function AgentTeamPage({
  projectId,
  projectName,
  currentUsername,
}: {
  projectId: number;
  projectName?: string;
  currentUsername: string;
}) {
  const [members, setMembers] = useState<ProjectTeammate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [brokenPhotos, setBrokenPhotos] = useState<Set<string>>(() => new Set());

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api('/api/inbox/team');
      if (!res.ok) {
        setError('Could not load team members.');
        return;
      }
      setMembers(await res.json());
    } catch {
      setError('Could not load team members.');
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="w-full space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-[-0.025em] text-white">
            Team{projectName ? <span className="text-zinc-500"> · {projectName}</span> : null}
          </h1>
          <p className="text-xs text-zinc-400 mt-1">
            Teammates assigned to this project. You can view who is on your team and their current workload.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full bg-white/[0.04] border border-white/[0.06] text-zinc-300">
          <Users className="w-3.5 h-3.5 text-emerald-400" />
          <span>{members.length} {members.length === 1 ? 'member' : 'members'}</span>
        </span>
      </header>

      {error && (
        <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900/50 p-2.5 rounded-lg">
          {error}
        </div>
      )}

      {loading ? (
        <BoneRows count={4} label="Loading team" />
      ) : (
        <div className="bg-white/[0.04] border border-white/[0.03] rounded-[22px] p-4 sm:p-5 divide-y divide-[#262629]">
          {members.map((m) => {
            const isSelf = m.username === currentUsername;
            const totalOpen = (m.open_chats ?? 0) + (m.open_tickets ?? 0);
            return (
              <div
                key={m.username}
                className="py-3 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="relative w-10 h-10 shrink-0 rounded-full bg-emerald-900/60 border border-emerald-700/60 flex items-center justify-center text-sm font-semibold text-emerald-300 uppercase">
                    {m.avatar_url && !brokenPhotos.has(m.username) ? (
                      <img
                        src={m.avatar_url}
                        alt={m.display_name}
                        onError={() => setBrokenPhotos((prev) => new Set(prev).add(m.username))}
                        className="w-full h-full rounded-full object-cover"
                      />
                    ) : (
                      m.display_name.charAt(0)
                    )}
                    <span
                      title={m.away ? 'Away' : 'Active'}
                      className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full ${
                        m.away ? 'bg-amber-400' : 'bg-emerald-400'
                      } border-2 border-[#141416]`}
                    />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-medium text-white truncate">{m.display_name}</span>
                      {m.role === 'admin' ? (
                        <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-violet-500/15 text-violet-300 font-medium">
                          <ShieldCheck className="w-3 h-3" />
                          Admin
                        </span>
                      ) : (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-medium">
                          Agent
                        </span>
                      )}
                      {isSelf && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/[0.08] text-zinc-200 font-medium">
                          You
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-zinc-500 mt-0.5 truncate">@{m.username}</div>
                  </div>
                </div>

                <div className="flex items-center gap-2 flex-wrap sm:justify-end">
                  <span className="inline-flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-full bg-white/[0.05] text-zinc-300">
                    <MessageCircle className="w-3 h-3 text-sky-400" />
                    <span>{m.open_chats ?? 0} {m.open_chats === 1 ? 'chat' : 'chats'}</span>
                  </span>
                  <span className="inline-flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-full bg-white/[0.05] text-zinc-300">
                    <TicketIcon className="w-3 h-3 text-amber-400" />
                    <span>{m.open_tickets ?? 0} {m.open_tickets === 1 ? 'ticket' : 'tickets'}</span>
                  </span>
                  {totalOpen === 0 && (
                    <span className="text-[11px] text-emerald-400/90 px-1">Available</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
