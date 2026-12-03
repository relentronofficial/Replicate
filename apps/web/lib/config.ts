/** The single seeded workspace of the lean MVP (see CLAUDE.md; auth and workspaces come later). */
export const WORKSPACE_ID = '01936b2a-0000-7000-8000-000000000002';

/** Browser calls go through this app's /api proxy, so they stay same-origin. */
export const API_BASE = `/api/v1/workspaces/${WORKSPACE_ID}`;
