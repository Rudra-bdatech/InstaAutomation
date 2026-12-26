import { useHandOver } from './HandOver';
import { BoneRows } from './Skeleton';
import { TEAM_GRID, TeamCount, TeammateCard, statusOf, useProjectPeople, type OpenWork } from './TeammateCard';

/** What teammates see: the same cards as admins. Agents can only hand over their own work, the
    project's manager anyone's. Accounts are for admins. */
export function AgentTeamPage({
  manager = false,
  projectName,
  currentUsername,
  onOpenWork,
}: {
  manager?: boolean;
  projectName?: string;
  currentUsername: string;
  onOpenWork: OpenWork;
}) {
  const { people, failed, load } = useProjectPeople();
  const handOver = useHandOver({ people, reload: load, currentUsername });
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-x-3 flex-wrap">
        <h1 className="page-title text-white">
          Team{projectName ? <span className="font-normal text-zinc-500"> · {projectName}</span> : null}
        </h1>
        <TeamCount total={people?.length ?? 0} people={people} />
      </div>

      {failed && !people && (
        <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900/50 p-2.5 rounded-lg">
          Could not load team members.
        </div>
      )}

      {people ? (
        <div className={TEAM_GRID}>
          {people.map((p) => (
            <TeammateCard
              key={p.username}
              name={p.display_name}
              avatarUrl={p.avatar_url}
              role={p.role}
              you={p.username === currentUsername}
              status={statusOf(p)}
              counts={{ chats: p.open_chats, tickets: p.open_tickets }}
              // Only your own: an agent may not be allowed to see everything a teammate has.
              onOpen={
                manager || p.username === currentUsername
                  ? (list) =>
                      onOpenWork(list, { username: p.username, name: p.display_name, you: p.username === currentUsername })
                  : undefined
              }
              teams={p.teams}
              actions={manager || p.username === currentUsername ? handOver.action(p.username, p.display_name) : []}
            >
              {(manager || p.username === currentUsername) && handOver.lentNote(p.username, p.display_name)}
            </TeammateCard>
          ))}
        </div>
      ) : (
        !failed && <BoneRows count={4} label="Loading team" />
      )}
      {handOver.ui}
    </div>
  );
}
