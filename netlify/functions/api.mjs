import { handle } from '../../src/server/api.js';
import { netlifyStore } from '../../src/server/stores.js';

export default async (req, context) => {
  const store = await netlifyStore();
  // The deploy id changes with every deploy; open pages use it to reload themselves.
  const build = context?.deploy?.id ?? process.env.COMMIT_REF ?? process.env.DEPLOY_ID ?? 'dev';
  return handle(req, { store, env: { INSTRUCTOR_KEY: process.env.INSTRUCTOR_KEY, COMMIT_REF: build } });
};

export const config = { path: '/api/*' };
