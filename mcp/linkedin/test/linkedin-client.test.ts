import { afterEach, describe, expect, it, vi } from "vitest";
import { LinkedInPostService, LinkedInToolError } from "../src/linkedin-client";

describe("LinkedInPostService", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps mock publishes idempotent by idempotency key", async () => {
    const service = new LinkedInPostService({
      mode: "mock",
      apiBaseUrl: "https://api.linkedin.com",
      apiVersion: "202606"
    });
    const draft = service.draftPost({
      runId: "run_1",
      summary: "Completed the core authentication module.",
      visibility: "PUBLIC"
    });

    const first = await service.publishPost({
      runId: "run_1",
      idempotencyKey: "run:run_1:step:publish_linkedin_post:action:publish_post",
      draftId: draft.draftId,
      visibility: "PUBLIC"
    });
    const replay = await service.publishPost({
      runId: "run_1",
      idempotencyKey: "run:run_1:step:publish_linkedin_post:action:publish_post",
      draftId: draft.draftId,
      visibility: "PUBLIC"
    });

    expect(first).toMatchObject({
      status: "published",
      replayed: false,
      source: "mock"
    });
    expect(replay).toMatchObject({
      postId: first.postId,
      replayed: true,
      source: "mock"
    });
  });

  it("requires explicit approval before real publishing", async () => {
    const service = new LinkedInPostService({
      mode: "real",
      accessToken: "linkedin_token",
      authorUrn: "urn:li:person:member_1",
      apiBaseUrl: "https://api.linkedin.test",
      apiVersion: "202606"
    });

    await expect(
      service.publishPost({
        runId: "run_1",
        idempotencyKey: "run:run_1:step:publish_linkedin_post:action:publish_post",
        postText: "Approved later.",
        visibility: "PUBLIC"
      })
    ).rejects.toMatchObject({
      errorContract: {
        code: "LINKEDIN_APPROVAL_REQUIRED",
        failureMode: "auth_required"
      }
    } satisfies Partial<LinkedInToolError>);
  });

  it("posts approved real publishes to the LinkedIn REST posts endpoint", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      new Response("{}", {
        status: 201,
        headers: {
          "x-restli-id": "urn:li:share:123"
        }
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const service = new LinkedInPostService({
      mode: "real",
      apiBaseUrl: "https://api.linkedin.test",
      apiVersion: "202606"
    });

    const response = await service.publishPost(
      {
        runId: "run_1",
        idempotencyKey: "run:run_1:step:publish_linkedin_post:action:publish_post",
        postText: "Published with approval.",
        visibility: "PUBLIC",
        approved: true
      },
      {
        accessToken: "user_token",
        authorUrn: "urn:li:person:member_1",
        credentialCacheKey: "conn_linkedin"
      }
    );

    expect(response).toMatchObject({
      postId: "urn:li:share:123",
      source: "linkedin",
      replayed: false
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.linkedin.test/rest/posts",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer user_token",
          "LinkedIn-Version": "202606",
          "X-Restli-Protocol-Version": "2.0.0"
        }),
        body: expect.stringContaining("urn:li:person:member_1")
      })
    );
  });
});
