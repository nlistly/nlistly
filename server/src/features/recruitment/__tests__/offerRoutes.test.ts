import express from "express";
import { describe, expect, it, vi } from "vitest";
import { createOfferRoutes } from "../offerRoutes.js";

const startDate = "2024-02-29";
const command = {
  kind: "accepted",
  body: " Confirmed ",
  requestId: "00000000-0000-4000-8000-000000000008",
};

function fixture() {
  const record = vi.fn();
  const router = createOfferRoutes({
    store: { get: vi.fn(), markRead: vi.fn(), record },
    requireAuthentication: (_req, _res, next) => next(),
    requirePermission: (_req, _res, next) => next(),
    username: () => "recruiter",
  });
  // Dispatch through the Express router without opening a listening socket.
  function post(body: object) {
    return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
      const req = Object.assign(Object.create(express.request), {
        url: "/42/offer/events",
        method: "POST",
        headers: { "content-type": "application/json", "transfer-encoding": "chunked" },
        body: JSON.parse(JSON.stringify(body)),
      }) as express.Request;
      const res = {
        statusCode: 200,
        set() {
          return this;
        },
        status(code: number) {
          this.statusCode = code;
          return this;
        },
        json(data: unknown) {
          resolve({ status: this.statusCode, body: data });
        },
      };
      router(req, res as unknown as express.Response, (error?: unknown) =>
        reject(error ?? new Error("Offer route did not respond."))
      );
    });
  }
  return { record, post };
}

describe("offer outcome input", () => {
  it.each([
    undefined,
    null,
    "",
    "2025-02-29",
    "2024-04-31",
    "0000-01-01",
    "2024-2-29",
    "2024-02-29T00:00:00Z",
    "2024-02-29\n",
    20240229,
  ])(
    "rejects a missing or invalid employment date (%j) before calling the store",
    async (plannedEmploymentStartDate) => {
      const { post, record } = fixture();
      expect((await post({ ...command, plannedEmploymentStartDate })).status).toBe(400);
      expect(record).not.toHaveBeenCalled();
    }
  );

  it("passes the exact backdated leap day to the store", async () => {
    const { post, record } = fixture();
    expect((await post({ ...command, plannedEmploymentStartDate: startDate })).status).toBe(201);
    expect(record).toHaveBeenCalledExactlyOnceWith(
      42,
      {
        ...command,
        body: "Confirmed",
        plannedEmploymentStartDate: startDate,
      },
      "recruiter"
    );
  });

  it.each(["declined", "message", "negotiating"])("rejects a date on %s only", async (kind) => {
    const { post, record } = fixture();
    expect((await post({ ...command, kind, plannedEmploymentStartDate: startDate })).status).toBe(
      400
    );
    expect(record).not.toHaveBeenCalled();
    expect((await post({ ...command, kind })).status).toBe(201);
    expect(record).toHaveBeenCalledExactlyOnceWith(
      42,
      { ...command, kind, body: "Confirmed" },
      "recruiter"
    );
  });
});
