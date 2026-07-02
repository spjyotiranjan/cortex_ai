import { SERVICE_NAMES, createHealthResponse } from "@cortex/shared";

export function GET() {
  return Response.json(createHealthResponse(SERVICE_NAMES.web));
}
