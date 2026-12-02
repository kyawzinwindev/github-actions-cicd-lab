import assert from "node:assert/strict";
import type http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createServer } from "./index.js";

describe("HTTP server", () => {
  let server: http.Server;
  let baseUrl: string;

  before(async () => {
    server = createServer();
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it("GET /health returns status ok and an ISO timestamp", async () => {
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /application\/json/);

    const body = (await res.json()) as { status: string; timestamp: string };
    assert.equal(body.status, "ok");
    assert.equal(Number.isNaN(Date.parse(body.timestamp)), false);
  });

  it("GET / returns service metadata", async () => {
    const res = await fetch(`${baseUrl}/`);
    assert.equal(res.status, 200);

    const body = (await res.json()) as { service: string; status: string };
    assert.equal(body.service, "github-actions-cicd-lab");
    assert.equal(body.status, "running");
  });

  it("returns 404 JSON for unknown routes", async () => {
    const res = await fetch(`${baseUrl}/non-existent`);
    assert.equal(res.status, 404);

    const body = (await res.json()) as { error: string };
    assert.equal(body.error, "Not Found");
  });
});
