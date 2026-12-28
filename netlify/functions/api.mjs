import { handle } from '../../src/server/api.js';
import { netlifyStore } from '../../src/server/stores.js';

export default async (req) => {
  const store = await netlifyStore();
  return handle(req, { store, env: { INSTRUCTOR_KEY: process.env.INSTRUCTOR_KEY } });
};

export const config = { path: '/api/*' };
