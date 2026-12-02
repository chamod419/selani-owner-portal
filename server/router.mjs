import {
  handleRequest,
} from "./api.mjs";

import {
  handleSync,
} from "./sync.mjs";

import {
  handleDataManagement,
} from "./data-management.mjs";

export function routeRequest(
  request,
  context = {},
) {
  const pathname =
    new URL(request.url).pathname;

  if (pathname === "/api/sync") {
    return handleSync(request);
  }

  if (pathname === "/api/data-admin") {
    return handleDataManagement(request);
  }

  return handleRequest(
    request,
    context,
  );
}