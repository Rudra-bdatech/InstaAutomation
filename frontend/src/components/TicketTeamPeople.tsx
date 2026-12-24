import { useEffect, useState } from 'react';
import { Pencil } from 'lucide-react';
import { api } from '../api';
import { TeamIcon } from './teamIcons';
import { smallPhoto } from '../smallPhoto';

/* Who is in a ticket team and how busy each of them is (Tickets page). */

export interface TeamPerson {
  username: string;
  display_name: string;
  has_access: boolean;
  /** Profile picture, when the person has set one. */
  avatar_url?: string | null;
  active: boolean;
  /** Active tickets of this team assigned to them. */
  open: number;
}

export interface TeamSummary {
  id: number;
  name: string;
  icon?: string | null;
  color?: string | null;
  members: TeamPerson[];
  open: number;
  unassigned: number;
}

const cache = new Map<number, { at: number; data: TeamSummary }>();

/** A team's people and workload; reuses an answer from the last 20 seconds (hover peeks). */
export async function fetchTeamSummary(teamId: number, fresh = false): Promise<TeamSummary | null> {
  const hit = cache.get(teamId);
  if (!fresh && hit && Date.now() - hit.at < 20000) return hit.data;
  const res = await api(`/api/tickets/teams/${teamId}/summary`);
  if (!res.ok) return null;
  const data: TeamSummary = await res.json();
  cache.set(teamId, { at: Date.now(), data });
  return data;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase() || '?';
}

function stuck(p: TeamPerson): string | null {
  if (!p.active) return 'account off';
  if (!p.has_access) return 'no access';
  return null;
}

/**
 * Apple-style person circle: the photo when there is one, otherwise grey with white initials.
 * A ring in the card's own colour separates overlapping circles; people who can't open the
 * project get a small amber dot.
 */
function Avatar({ person, size = 'md' }: { person: TeamPerson; size?: 'sm' | 'md' }) {
  const problem = stuck(person);
  // A broken or removed picture falls back to initials.
  const [broken, setBroken] = useState(false);
  const photo = person.avatar_url && !broken ? person.avatar_url : null;
  const box = size === 'md' ? 'w-8 h-8 text-[12px]' : 'w-7 h-7 text-[11px]';
  return (
    <span
      title={problem ? `${person.display_name} (${problem})` : person.display_name}
      className={`team-av relative ${box} shrink-0 rounded-full inline-flex`}
    >
      <span className="w-full h-full rounded-full overflow-hidden inline-flex items-center justify-center font-medium tracking-wide text-white bg-gradient-to-b from-[#a9aeb7] to-[#858a93]">
        {photo ? (
          <img
            src={smallPhoto(photo)}
            alt=""
            referrerPolicy="no-referrer"
            onError={() => setBroken(true)}
            className="w-full h-full object-cover"
          />
        ) : (
          initials(person.display_name)
        )}
      </span>
      {problem && (
        <span className="team-av absolute -right-0.5 -bottom-0.5 w-2.5 h-2.5 rounded-full bg-amber-400" />
      )}
    </span>
  );
}

/** Shown above a team's tickets: how many people, who, and how many tickets each one has. */
export function TeamStrip({
  teamId,
  refreshKey,
  onEditTeams,
}: {
  teamId: number;
  refreshKey: unknown;
  onEditTeams?: () => void;
}) {
  const [data, setData] = useState<TeamSummary | null>(null);

  useEffect(() => {
    let live = true;
    void fetchTeamSummary(teamId, true).then((d) => live && setData(d));
    return () => {
      live = false;
    };
  }, [teamId, refreshKey]);

  if (!data || data.id !== teamId) return null;
  const people = [...data.members].sort((a, b) => b.open - a.open || a.display_name.localeCompare(b.display_name));
  const shown = people.slice(0, 8);
  return (
    <div className="rounded-2xl bg-white/[0.03] border border-white/[0.06] px-3 py-2.5 space-y-2 text-xs">
      <div className="flex items-center gap-2 min-w-0">
        <TeamIcon team={data} />
        <span className="font-semibold text-white truncate">{data.name}</span>
        <span className="shrink-0 text-zinc-500">
          · {data.members.length} {data.members.length === 1 ? 'person' : 'people'}
        </span>
        <span className="hidden sm:flex -space-x-2.5 shrink-0 pl-1" aria-hidden>
          {shown.map((p, i) => (
            <span key={p.username} className="relative inline-flex" style={{ zIndex: shown.length - i }}>
              <Avatar person={p} />
            </span>
          ))}
          {people.length > shown.length && (
            <span className="team-av relative w-8 h-8 rounded-full inline-flex items-center justify-center text-[11px] font-medium text-white bg-gradient-to-b from-[#a9aeb7] to-[#858a93]">
              +{people.length - shown.length}
            </span>
          )}
        </span>
        {onEditTeams && (
          <button
            type="button"
            onClick={onEditTeams}
            className="ml-auto shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-white/[0.08] text-zinc-300 hover:text-white hover:bg-white/[0.06]"
          >
            <Pencil className="w-3 h-3" /> Edit team
          </button>
        )}
      </div>
      {people.length === 0 ? (
        <div className="text-zinc-500">Nobody is in this team yet.</div>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">
          {people.map((p) => {
            const problem = stuck(p);
            return (
              <span
                key={p.username}
                className={`inline-flex items-center gap-1 h-6 px-2.5 rounded-full border ${
                  problem
                    ? 'border-amber-500/30 bg-amber-500/[0.08] text-amber-200'
                    : 'border-white/[0.07] bg-white/[0.04] text-zinc-300'
                }`}
              >
                {p.display_name}
                <span className={p.open ? 'font-semibold text-white' : 'text-zinc-500'}>{p.open}</span>
                {problem && <span className="text-[10px] text-amber-300">· {problem}</span>}
              </span>
            );
          })}
        </div>
      )}
      <div className="text-zinc-500">
        {data.open} active {data.open === 1 ? 'ticket' : 'tickets'}
        {' · '}
        <span className={data.unassigned ? 'text-amber-300 font-medium' : ''}>
          {data.unassigned} not picked up yet
        </span>
      </div>
    </div>
  );
}

/** Small card beside a team in the side list, shown while the mouse rests on it. */
export function TeamPeek({ data, top, left }: { data: TeamSummary; top: number; left: number }) {
  return (
    <div
      role="tooltip"
      style={{ top, left }}
      className="team-peek fixed z-50 w-60 rounded-xl bg-[#1c1c1f] border border-[#262629] shadow-xl p-3 text-xs space-y-2 pointer-events-none"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 min-w-0">
          <TeamIcon team={data} />
          <span className="font-semibold text-white truncate">{data.name}</span>
        </span>
        <span className="shrink-0 text-zinc-500">
          {data.members.length} {data.members.length === 1 ? 'person' : 'people'}
        </span>
      </div>
      {data.members.length === 0 ? (
        <div className="text-zinc-500">Nobody in this team yet.</div>
      ) : (
        <ul className="space-y-1.5">
          {data.members.slice(0, 10).map((p) => {
            const problem = stuck(p);
            return (
              <li key={p.username} className="flex items-center gap-2">
                <Avatar person={p} size="sm" />
                <span className="flex-1 min-w-0 truncate text-zinc-200">{p.display_name}</span>
                {problem ? (
                  <span className="shrink-0 text-[10px] text-amber-300">{problem}</span>
                ) : (
                  <span className="shrink-0 text-zinc-500 tabular-nums">{p.open} open</span>
                )}
              </li>
            );
          })}
          {data.members.length > 10 && (
            <li className="text-zinc-500">and {data.members.length - 10} more</li>
          )}
        </ul>
      )}
      <div className="pt-1 border-t border-[#262629] text-zinc-500">
        {data.unassigned} {data.unassigned === 1 ? 'ticket' : 'tickets'} not picked up yet
      </div>
    </div>
  );
}
