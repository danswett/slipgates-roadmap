import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { validRoadmap } from '../site/live-public.mjs';

export async function publishLive(value, request = fetch, env = process.env) {
  if (!validRoadmap(value) || Date.now() - Date.parse(value.updatedAt) > 2700000)
    throw new Error('Refusing to publish invalid or expired public roadmap');
  const api = async (path, method = 'GET', body) => {
    const response = await request(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/${path}`, {
      method, headers: { Authorization: `Bearer ${env.GH_TOKEN}`, Accept: 'application/vnd.github+json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (response.status === 404 && method === 'GET') return undefined;
    if (!response.ok) throw new Error(`Public roadmap publication failed (${response.status})`);
    return response.json();
  };
  if (!await api('git/ref/heads/live-data'))
    await api('git/refs', 'POST', { ref: 'refs/heads/live-data', sha: env.GITHUB_SHA });
  const old = await api('contents/roadmap.json?ref=live-data');
  await api('contents/roadmap.json', 'PUT', { message: 'Refresh public roadmap data', branch: 'live-data',
    content: Buffer.from(JSON.stringify(value)).toString('base64'), ...(old ? { sha: old.sha } : {}) });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await publishLive(JSON.parse(readFileSync('data/roadmap.json', 'utf8')));
