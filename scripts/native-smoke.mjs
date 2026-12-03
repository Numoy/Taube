import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const output = resolve('verification/native-smoke');
const record = join(output, 'fixture.json');
const workspace = join(
  homedir(),
  'Library/Application Support/local.fieldwork.postgres/projects.json',
);
const [mode] = process.argv.slice(2);
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const write = (path, value) => {
  const temporary = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  renameSync(temporary, path);
};
const stoppedApp = () => {
  const result = spawnSync('/usr/bin/pgrep', ['-x', 'fieldwork']);
  if (result.status !== 1)
    throw new Error(
      'Quit BirdSQL normally after finishing transactions before attaching or cleaning up a fixture.',
    );
};
const run = (bin, name, args) =>
  execFileSync(join(bin, name), args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 30000,
  });
const sql = (fixture, query) =>
  run(fixture.bin, 'psql', [
    '-X',
    '-h',
    '127.0.0.1',
    '-p',
    String(fixture.port),
    '-U',
    'birdsql_smoke',
    '-d',
    'postgres',
    '-v',
    'ON_ERROR_STOP=1',
    '-At',
    '-c',
    query,
  ]).trim();

try {
  if (process.platform !== 'darwin')
    throw new Error('The interactive native smoke fixture requires macOS.');
  if (
    !['prepare', 'attach', 'observe', 'verify', 'cleanup'].includes(mode) ||
    process.argv.length !== 3
  )
    throw new Error('Usage: yarn test:native prepare|attach|observe|verify|cleanup');
  if (mode === 'prepare') {
    if (existsSync(record))
      throw new Error('A native fixture already exists. Finish and clean it up first.');
    const bin =
      process.env.FIELDWORK_POSTGRES_BIN ||
      [
        '/opt/homebrew/opt/postgresql@17/bin',
        '/usr/local/opt/postgresql@17/bin',
        ...(process.env.PATH ?? '').split(':'),
      ].find((directory) => directory && existsSync(join(directory, 'initdb')));
    if (!bin)
      throw new Error(
        'Install PostgreSQL 17 or set FIELDWORK_POSTGRES_BIN before preparing the native fixture.',
      );
    const server = createServer();
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const port = server.address().port;
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    const directory = mkdtempSync(join(tmpdir(), 'birdsql-native-'));
    const fixture = {
      version: 1,
      directory,
      bin,
      port,
      projectId: randomUUID(),
      attached: false,
      priorActiveProject: null,
    };
    mkdirSync(output, { recursive: true, mode: 0o700 });
    write(record, fixture);
    run(bin, 'initdb', [
      '-D',
      join(directory, 'data'),
      '-U',
      'birdsql_smoke',
      '--auth=trust',
      '--no-locale',
      '--encoding=UTF8',
    ]);
    run(bin, 'pg_ctl', [
      '-D',
      join(directory, 'data'),
      '-l',
      join(directory, 'postgres.log'),
      '-o',
      `-h 127.0.0.1 -p ${port} -k ${directory}`,
      '-w',
      'start',
    ]);
    sql(
      fixture,
      "CREATE TABLE session_review(id integer PRIMARY KEY, note text NOT NULL); INSERT INTO session_review VALUES (1,'original'),(2,'second'); CREATE TYPE review_status AS ENUM ('active','paused'); CREATE TABLE export_review(id integer PRIMARY KEY, note text, status review_status DEFAULT 'active', data jsonb DEFAULT '{}', tags text[] DEFAULT '{}', created date DEFAULT CURRENT_DATE); INSERT INTO export_review(id,note) SELECT n, 'Row ' || n FROM generate_series(1,6201) n;",
    );
    sql(
      fixture,
      "CREATE TABLE related_customers (tenant text NOT NULL, id integer NOT NULL, name text NOT NULL, PRIMARY KEY (tenant,id)); CREATE TABLE related_orders (id integer PRIMARY KEY, tenant text NOT NULL, customer_id integer NOT NULL, note text, FOREIGN KEY (tenant,customer_id) REFERENCES related_customers(tenant,id)); INSERT INTO related_customers VALUES ('north',1,'Ada'),('south',1,'Grace'); INSERT INTO related_orders VALUES (10,'north',1,'First order'),(11,'south',1,'Second order');",
    );
    writeFileSync(join(output, 'import.csv'), 'id,note\n6202,import first\n6203,import second\n', {
      mode: 0o600,
    });
    const profileId = randomUUID(),
      readOnlyId = randomUUID();
    const tabs = [
      'Session A',
      'Session B',
      'Selection',
      'Relationships',
      'Read only',
      'Query plan',
    ].map((name, index) => {
      const query =
        index === 2
          ? "SELECT 'selected' AS result;\nSELECT 'caret' AS result;"
          : index === 3 || index === 4
            ? 'SELECT * FROM public.related_orders ORDER BY id;'
            : index === 5
              ? 'SELECT * FROM public.export_review WHERE id > 6000 ORDER BY id;'
              : 'SELECT * FROM public.session_review ORDER BY id;';
      return {
        id: randomUUID(),
        name,
        sql: query,
        savedSql: query,
        path: null,
        dataSourceId: index === 4 ? readOnlyId : profileId,
        schemaName: 'public',
        ...(index === 1 || index === 4 ? { databaseSessionId: randomUUID() } : {}),
      };
    });
    write(join(output, 'project.json'), {
      id: fixture.projectId,
      name: 'BirdSQL Native Smoke',
      profiles: [
        {
          id: profileId,
          config: {
            name: 'Native smoke fixture',
            host: '127.0.0.1',
            port,
            database: 'postgres',
            user: 'birdsql_smoke',
            password: '',
            tls: 'disable',
            environment: 'development',
          },
          requiresPassword: false,
          sourceId: null,
          sourcePath: null,
          warnings: [],
        },
        {
          id: readOnlyId,
          config: {
            name: 'Native smoke read only',
            host: '127.0.0.1',
            port,
            database: 'postgres',
            user: 'birdsql_smoke',
            password: '',
            tls: 'disable',
            environment: 'production',
            readOnly: true,
          },
          requiresPassword: false,
          sourceId: null,
          sourcePath: null,
          warnings: [],
        },
      ],
      tabs,
      activeTabId: tabs[0].id,
      history: [],
      sidebarWidth: 300,
    });
    console.log(
      `Synthetic PostgreSQL ready on 127.0.0.1:${port}. Finish transactions and quit BirdSQL normally, then run yarn test:native attach. Follow docs/NATIVE_SMOKE.md.`,
    );
  } else {
    const fixture = json(record);
    if (
      fixture.version !== 1 ||
      !basename(fixture.directory).startsWith('birdsql-native-') ||
      !resolve(fixture.directory).startsWith(resolve(tmpdir()) + '/')
    )
      throw new Error('Invalid native fixture ownership record.');
    if (mode === 'attach') {
      stoppedApp();
      if (fixture.attached) throw new Error('The fixture is already attached.');
      const saved = json(workspace);
      if (
        !Array.isArray(saved.projects) ||
        saved.projects.some((project) => project.id === fixture.projectId)
      )
        throw new Error('Invalid workspace or duplicate fixture.');
      write(join(output, 'workspace-before.json'), saved);
      write(record, { ...fixture, attached: true, priorActiveProject: saved.activeProjectId });
      write(workspace, {
        ...saved,
        projects: [...saved.projects, json(join(output, 'project.json'))],
        activeProjectId: fixture.projectId,
      });
      execFileSync('/usr/bin/open', ['-a', '/Applications/BirdSQL.app']);
      console.log(
        'Opened the temporary native smoke project. Original projects are retained. Follow docs/NATIVE_SMOKE.md.',
      );
    } else if (mode === 'observe')
      console.log(sql(fixture, "SELECT id || '|' || note FROM session_review ORDER BY id"));
    else if (mode === 'verify') {
      const rows = sql(fixture, "SELECT id || '|' || note FROM session_review ORDER BY id");
      if (rows !== '1|original\n3|new row')
        throw new Error(`Unexpected committed fixture rows:\n${rows}`);
      if (sql(fixture, 'SELECT count(*) FROM export_review') !== '6201')
        throw new Error('The export fixture row count changed.');
      if (
        sql(fixture, 'SELECT count(*) FROM related_orders') !== '2' ||
        sql(fixture, 'SELECT count(*) FROM related_customers') !== '2'
      )
        throw new Error('The read-only relationship fixtures changed.');
      write(join(output, 'database-result.json'), {
        verifiedAt: new Date().toISOString(),
        rows: [
          [1, 'original'],
          [3, 'new row'],
        ],
        exportRows: 6201,
      });
      console.log(
        'Database commit/rollback/add/delete assertions passed. UI observations must be recorded separately; this command does not automate clicks.',
      );
    } else {
      if (fixture.attached) {
        stoppedApp();
        const before = json(join(output, 'workspace-before.json'));
        const current = json(workspace);
        const contains = (actual, expected) =>
          expected && typeof expected === 'object'
            ? Array.isArray(expected)
              ? Array.isArray(actual) &&
                actual.length === expected.length &&
                expected.every((value, index) => contains(actual[index], value))
              : actual &&
                Object.entries(expected).every(([key, value]) => contains(actual[key], value))
            : isDeepStrictEqual(actual, expected);
        for (const project of before.projects)
          if (
            !contains(
              current.projects.find((candidate) => candidate.id === project.id),
              project,
            )
          )
            throw new Error(
              'An original project changed during review. Preserve both workspace files and reconcile it before cleanup.',
            );
        write(workspace, {
          ...current,
          projects: current.projects.filter((project) => project.id !== fixture.projectId),
          activeProjectId: current.projects.some(
            (project) => project.id === fixture.priorActiveProject,
          )
            ? fixture.priorActiveProject
            : before.activeProjectId,
        });
      }
      if (existsSync(join(fixture.directory, 'data/postmaster.pid')))
        run(fixture.bin, 'pg_ctl', [
          '-D',
          join(fixture.directory, 'data'),
          '-m',
          'fast',
          '-w',
          'stop',
        ]);
      rmSync(fixture.directory, { recursive: true, force: true });
      renameSync(record, join(output, `completed-${fixture.projectId}.json`));
      console.log(
        'Owned fixture removed and original project selection restored. Backups and review evidence remain ignored under verification/native-smoke.',
      );
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
