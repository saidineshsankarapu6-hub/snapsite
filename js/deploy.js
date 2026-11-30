// deploy.js — one-click publish to the USER's own GitHub account.
//
// v1 uses a GitHub Personal Access Token (fine-grained or classic with "repo")
// entered by the user. This needs ZERO backend and works entirely from the
// browser (GitHub's REST API allows CORS). It:
//   1. creates (or reuses) a repo in the user's account
//   2. pushes the project files in a single commit (Git Data API)
//   3. enables GitHub Pages -> returns a live https://<user>.github.io/<repo>/ URL
//
// A future "Connect with GitHub / Vercel" OAuth flow can replace the token step
// by adding ONE small serverless function for the OAuth exchange — the push +
// publish logic below stays the same.

const API = 'https://api.github.com';
const K_TOKEN = 'ps.gh.token';
const K_PERSIST = 'ps.gh.persist';

export const deploy = {
  isPersisted() { return localStorage.getItem(K_PERSIST) === '1'; },
  setPersist(on) { localStorage.setItem(K_PERSIST, on ? '1' : '0'); },
  getToken() {
    return (deploy.isPersisted() ? localStorage.getItem(K_TOKEN) : null) || sessionStorage.getItem(K_TOKEN) || '';
  },
  setToken(t) {
    const store = deploy.isPersisted() ? localStorage : sessionStorage;
    const other = deploy.isPersisted() ? sessionStorage : localStorage;
    if (t) store.setItem(K_TOKEN, t); else store.removeItem(K_TOKEN);
    other.removeItem(K_TOKEN);
  },
  clearToken() { sessionStorage.removeItem(K_TOKEN); localStorage.removeItem(K_TOKEN); },
  hasToken() { return !!deploy.getToken(); },

  async whoami() {
    const u = await gh('GET', '/user');
    return { login: u.login, name: u.name, avatar: u.avatar_url };
  },

  // Create/reuse the repo and push all files in one commit. extraFiles lets a
  // target add config (e.g. render.yaml). Returns { owner, repo, branch, repoUrl }.
  async pushToRepo(project, { repoName, onStep = () => {}, extraFiles = {} } = {}) {
    if (!deploy.getToken()) throw new Error('No GitHub token. Connect GitHub first.');
    onStep('Checking your GitHub account…');
    const me = await gh('GET', '/user');
    const owner = me.login;
    const repo = sanitizeRepo(repoName || project.name || 'my-site');

    onStep(`Preparing repository "${repo}"…`);
    let repoInfo = await gh('GET', `/repos/${owner}/${repo}`).catch(() => null);
    if (!repoInfo) {
      repoInfo = await gh('POST', '/user/repos', {
        name: repo, description: 'Built with Snapsite', auto_init: true, private: false,
      });
      await wait(1200); // auto_init needs a moment to create the first commit
    }
    const branch = repoInfo.default_branch || 'main';

    onStep('Uploading files…');
    await pushFiles(owner, repo, branch, { ...project.files, ...extraFiles }, onStep);

    return { owner, repo, branch, repoUrl: repoInfo.html_url };
  },

  // GitHub Pages target: push + enable Pages. Returns { pagesUrl, repoUrl, repo, owner }.
  async publish(project, { repoName, onStep = () => {} } = {}) {
    const r = await deploy.pushToRepo(project, { repoName, onStep });
    onStep('Enabling GitHub Pages…');
    const pagesUrl = await enablePages(r.owner, r.repo, r.branch);
    return { repo: r.repo, owner: r.owner, repoUrl: r.repoUrl, pagesUrl: pagesUrl || `https://${r.owner}.github.io/${r.repo}/` };
  },
};

// ================= Vercel (true one-click via /api/deploy/vercel) =================
const VK_TOKEN = 'ps.vercel.token';
const VK_PERSIST = 'ps.vercel.persist';

export const vercel = {
  isPersisted() { return localStorage.getItem(VK_PERSIST) === '1'; },
  setPersist(on) { localStorage.setItem(VK_PERSIST, on ? '1' : '0'); },
  getToken() { return (vercel.isPersisted() ? localStorage.getItem(VK_TOKEN) : null) || sessionStorage.getItem(VK_TOKEN) || ''; },
  setToken(t) {
    const store = vercel.isPersisted() ? localStorage : sessionStorage;
    const other = vercel.isPersisted() ? sessionStorage : localStorage;
    if (t) store.setItem(VK_TOKEN, t); else store.removeItem(VK_TOKEN);
    other.removeItem(VK_TOKEN);
  },
  clearToken() { sessionStorage.removeItem(VK_TOKEN); localStorage.removeItem(VK_TOKEN); },
  hasToken() { return !!vercel.getToken(); },

  // Deploy straight to the user's Vercel via our serverless proxy. Returns { url }.
  async deploy(project, { name, onStep = () => {} } = {}) {
    const token = vercel.getToken();
    if (!token) throw new Error('No Vercel token. Connect Vercel first.');
    onStep('Uploading to Vercel…');
    let res;
    try {
      res = await fetch('/api/deploy/vercel', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, name: sanitizeRepo(name || project.name), files: project.files }),
      });
    } catch {
      throw new Error('Could not reach the deploy function. Run the app with "node server.mjs" (or deploy it to Cloudflare Pages).');
    }
    if ([404, 405, 501].includes(res.status)) {
      throw new Error('This server has no deploy function. Open the app on the Node server (run "node server.mjs") or deploy it to Cloudflare Pages — a plain static/Python server can\'t deploy.');
    }
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('application/json')) {
      throw new Error('Deploy function not available here. Run "node server.mjs" (not a plain static server) and open that URL.');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Vercel deploy failed (${res.status}).`);
    return { url: data.url };
  },
};

// ---- Push all files as ONE commit using the Git Data API ----
async function pushFiles(owner, repo, branch, files, onStep) {
  // current ref -> latest commit -> base tree
  const ref = await gh('GET', `/repos/${owner}/${repo}/git/ref/heads/${branch}`);
  const latestCommitSha = ref.object.sha;
  const latestCommit = await gh('GET', `/repos/${owner}/${repo}/git/commits/${latestCommitSha}`);
  const baseTree = latestCommit.tree.sha;

  // Create a blob per file (base64 so binary/data-URL assets survive).
  const tree = [];
  const names = Object.keys(files);
  let i = 0;
  for (const path of names) {
    i++;
    onStep(`Uploading files… (${i}/${names.length})`);
    const { content, encoding } = blobFor(files[path]);
    const blob = await gh('POST', `/repos/${owner}/${repo}/git/blobs`, { content, encoding });
    tree.push({ path, mode: '100644', type: 'blob', sha: blob.sha });
  }

  const newTree = await gh('POST', `/repos/${owner}/${repo}/git/trees`, { base_tree: baseTree, tree });
  const commit = await gh('POST', `/repos/${owner}/${repo}/git/commits`, {
    message: 'Publish from Snapsite', tree: newTree.sha, parents: [latestCommitSha],
  });
  await gh('PATCH', `/repos/${owner}/${repo}/git/refs/heads/${branch}`, { sha: commit.sha });
}

async function enablePages(owner, repo, branch) {
  const body = { source: { branch, path: '/' } };
  // Try to read existing config first.
  const existing = await gh('GET', `/repos/${owner}/${repo}/pages`).catch(() => null);
  try {
    if (existing) {
      await gh('PUT', `/repos/${owner}/${repo}/pages`, body).catch(() => {});
    } else {
      await gh('POST', `/repos/${owner}/${repo}/pages`, body);
    }
  } catch (e) {
    // Pages may need a few seconds after repo creation; non-fatal.
    console.warn('Pages enable:', e.message);
  }
  const info = await gh('GET', `/repos/${owner}/${repo}/pages`).catch(() => null);
  return info?.html_url || null;
}

// ---- GitHub REST helper ----
async function gh(method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: {
      'Authorization': `Bearer ${deploy.getToken()}`,
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) throw new Error('GitHub: invalid or expired token.');
    if (res.status === 403) throw new Error('GitHub: forbidden — token is missing repo/pages permission, or rate-limited.');
    if (res.status === 404 && method === 'GET') { const e = new Error('Not found'); e.status = 404; throw e; }
    throw new Error('GitHub: ' + (data.message || res.statusText) + (data.errors ? ' — ' + JSON.stringify(data.errors) : ''));
  }
  return data;
}

function toBase64(str) {
  // Handle full UTF-8 safely.
  return btoa(unescape(encodeURIComponent(str)));
}
// Produce {content, encoding:'base64'} for GitHub blobs. Data-URL assets keep
// their real binary bytes instead of being double-encoded as text.
function blobFor(value) {
  if (typeof value === 'string' && value.startsWith('data:')) {
    const comma = value.indexOf(',');
    const meta = value.slice(5, comma);
    const payload = value.slice(comma + 1);
    if (/;base64/i.test(meta)) return { content: payload, encoding: 'base64' };
    return { content: toBase64(decodeURIComponent(payload)), encoding: 'base64' };
  }
  return { content: toBase64(value), encoding: 'base64' };
}
function sanitizeRepo(name) {
  return (name || 'site').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 90) || 'my-site';
}
const wait = (ms) => new Promise(r => setTimeout(r, ms));
