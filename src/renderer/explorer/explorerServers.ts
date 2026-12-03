import type { ImportedSource } from '../../shared/types';

export interface ServerMember {
  serverId: string;
  serverName: string;
  host: string;
  label: string;
}

function serverOf(profile: ImportedSource) {
  const { host, port, ssh } = profile.config;
  return ssh?.enabled
    ? { id: `${host}:${port}@${ssh.host}:${ssh.port}`, host: ssh.host }
    : { id: `${host}:${port}`, host };
}

function sharedWords(names: string[]) {
  const words = names.map((name) => name.trim().split(/\s+/));
  let length = 0;
  while (
    words.every(
      (parts) =>
        length < parts.length && parts[length].toLowerCase() === words[0][length].toLowerCase(),
    )
  )
    length++;
  return words[0].slice(0, length).join(' ');
}

export function groupSourcesByServer(profiles: ImportedSource[]): Map<string, ServerMember> {
  const servers = new Map<string, ImportedSource[]>();
  for (const profile of profiles) {
    const { id } = serverOf(profile);
    servers.set(id, [...(servers.get(id) ?? []), profile]);
  }
  const members = new Map<string, ServerMember>();
  for (const [serverId, group] of servers) {
    if (group.length < 2) continue;
    const { host } = serverOf(group[0]);
    const serverName = sharedWords(group.map((profile) => profile.config.name)) || host;
    for (const profile of group) {
      const { database, user } = profile.config;
      const sameDatabase = group.filter((other) => other.config.database === database);
      const label =
        sameDatabase.length === 1
          ? database
          : sameDatabase.filter((other) => other.config.user === user).length === 1
            ? `${database} (${user})`
            : profile.config.name;
      members.set(profile.id, { serverId, serverName, host, label });
    }
  }
  return members;
}
