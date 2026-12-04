import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const workflowBot = 'github-actions[bot]';
const workflowAuthor = '41898282+github-actions[bot]@users.noreply.github.com';
const branchPattern = /^bot\/catalog-refresh-[0-9a-f]{12}(?:-[0-9]+-[0-9]+)?$/;
const oid = /^[0-9a-f]{40}$/;

export type PullHead = { number: number; branch: string; repository: string | null; sha: string; openedBy: string };
type Commit = {
  oid: string; tree: { oid: string }; author: { email: string | null } | null;
  signature: { isValid: boolean; wasSignedByGitHub: boolean } | null;
};

export interface RefreshGitHub {
  openPulls(): Promise<PullHead[]>;
  commit(sha: string): Promise<Commit | null>;
  hasBranch(branch: string): Promise<boolean>;
  createBranch(branch: string, sha: string): Promise<void>;
  commitSnapshot(branch: string, sha: string, snapshot: Buffer): Promise<Commit>;
  openPull(branch: string, body: string): Promise<number>;
  supersede(number: number): Promise<void>;
}

type Candidate = {
  repository: string; preferred: string; attempt: string; base: string; tree: string; snapshot: Buffer; body: string;
};

function sameRepository(pull: PullHead, repository: string): boolean {
  return pull.repository?.toLowerCase() === repository.toLowerCase();
}

function verifiedHead(commit: Commit | null, sha: string, tree: string): boolean {
  return commit !== null && oid.test(sha) && commit.oid === sha && commit.tree.oid === tree &&
    commit.author?.email === workflowAuthor && commit.signature?.isValid === true &&
    commit.signature.wasSignedByGitHub === true;
}

export async function publishRefresh(candidate: Candidate, github: RefreshGitHub): Promise<void> {
  const { repository, preferred, attempt, base, tree, snapshot, body } = candidate;
  if (!/^bot\/catalog-refresh-[0-9a-f]{12}$/.test(preferred) || !/^[0-9]+-[0-9]+$/.test(attempt) ||
      !oid.test(base) || !oid.test(tree)) throw new Error();
  const open = await github.openPulls();
  const sameCandidate = (pull: PullHead) => branchPattern.test(pull.branch) &&
    (pull.branch === preferred || pull.branch.startsWith(preferred + '-'));
  let retained: number | undefined;
  for (const pull of open.filter(sameCandidate)) {
    if (sameRepository(pull, repository) && oid.test(pull.sha) && verifiedHead(await github.commit(pull.sha), pull.sha, tree)) {
      retained = pull.number;
      break;
    }
  }
  if (retained === undefined) {
    const branch = open.some(sameCandidate) || await github.hasBranch(preferred) ? `${preferred}-${attempt}` : preferred;
    // A new ref is created at the validated checkout. The commit mutation is
    // conditional on that exact head and GitHub assigns and signs its author.
    await github.createBranch(branch, base);
    const commit = await github.commitSnapshot(branch, base, snapshot);
    if (!verifiedHead(commit, commit.oid, tree)) throw new Error();
    retained = await github.openPull(branch, body);
  }
  for (const pull of open) {
    if (pull.number !== retained && (sameCandidate(pull) ||
        (branchPattern.test(pull.branch) && sameRepository(pull, repository) && pull.openedBy === workflowBot))) {
      await github.supersede(pull.number);
    }
  }
}

const commitFields = 'oid tree { oid } author { email } signature { isValid wasSignedByGitHub }';

function githubClient(repository: string, token: string): RefreshGitHub {
  const repoPath = '/repos/' + repository;
  const [owner, name] = repository.split('/');
  async function api<T>(path: string, method = 'GET', body?: object): Promise<T> {
    const response = await fetch('https://api.github.com' + path, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
        'x-github-api-version': '2022-11-28',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw Object.assign(new Error(), { status: response.status });
    return await response.json() as T;
  }
  async function graphql<T>(query: string, variables: object): Promise<T> {
    const result = await api<{ data?: T; errors?: unknown }>('/graphql', 'POST', { query, variables });
    if (result.errors !== undefined || result.data === undefined) throw new Error();
    return result.data;
  }
  return {
    async openPulls() {
      type Row = {
        number: number; head: { ref: string; sha: string; repo: { full_name: string } | null }; user: { login: string };
      };
      const pulls: PullHead[] = [];
      for (let page = 1; ; page++) {
        const rows = await api<Row[]>(`${repoPath}/pulls?state=open&base=main&per_page=100&page=${page}`);
        for (const row of rows) {
          if (!Number.isSafeInteger(row.number) || row.number < 1) throw new Error();
          pulls.push({ number: row.number, branch: row.head.ref, sha: row.head.sha,
            repository: row.head.repo?.full_name ?? null, openedBy: row.user.login });
        }
        if (rows.length < 100) return pulls;
      }
    },
    async commit(sha) {
      const data = await graphql<{ repository: { object: Commit | null } }>(
        `query($owner:String!,$name:String!,$sha:GitObjectID!){repository(owner:$owner,name:$name){object(oid:$sha){... on Commit { ${commitFields} }}}}`,
        { owner, name, sha });
      return data.repository.object;
    },
    async hasBranch(branch) {
      try {
        await api(`${repoPath}/git/ref/heads/${branch}`);
        return true;
      } catch (error) {
        if ((error as { status?: number }).status === 404) return false;
        throw error;
      }
    },
    async createBranch(branch, sha) {
      await api(`${repoPath}/git/refs`, 'POST', { ref: `refs/heads/${branch}`, sha });
    },
    async commitSnapshot(branch, sha, snapshot) {
      const data = await graphql<{ createCommitOnBranch: { commit: Commit } }>(
        `mutation($input:CreateCommitOnBranchInput!){createCommitOnBranch(input:$input){commit{ ${commitFields} }}}`,
        { input: { branch: { repositoryNameWithOwner: repository, branchName: branch }, expectedHeadOid: sha,
          message: { headline: 'Refresh catalog snapshot' },
          fileChanges: { additions: [{ path: 'catalog/snapshot.json', contents: snapshot.toString('base64') }] } } });
      return data.createCommitOnBranch.commit;
    },
    async openPull(branch, body) {
      const result = await api<{ number: number }>(`${repoPath}/pulls`, 'POST',
        { base: 'main', head: branch, title: 'Refresh catalog snapshot', body });
      if (!Number.isSafeInteger(result.number) || result.number < 1) throw new Error();
      return result.number;
    },
    async supersede(number) {
      await api(`${repoPath}/issues/${number}/comments`, 'POST', { body: 'Superseded by a new catalog snapshot.' });
      await api(`${repoPath}/pulls/${number}`, 'PATCH', { state: 'closed' });
    },
  };
}

if (import.meta.main) {
  try {
    const { GITHUB_REPOSITORY: repository, REFRESH_TOKEN: token, GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: attempt } = process.env;
    const [, , preferred, bodyPath] = process.argv;
    if (!repository || !/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(repository) || !token || !run || !attempt ||
        process.argv.length !== 4 || preferred === undefined || bodyPath === undefined) throw new Error();
    const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const base = git('rev-parse', 'HEAD');
    const tree = git('write-tree');
    if (git('rev-parse', 'HEAD^{tree}') === tree || git('diff', '--cached', '--name-only') !== 'catalog/snapshot.json') throw new Error();
    await publishRefresh({ repository, preferred, attempt: `${run}-${attempt}`, base, tree,
      snapshot: readFileSync('catalog/snapshot.json'), body: readFileSync(bodyPath, 'utf8') }, githubClient(repository, token));
    process.stdout.write('Verified refresh pull request is open.\n');
  } catch {
    process.stderr.write('Catalog refresh publishing failed.\n');
    process.exitCode = 1;
  }
}
