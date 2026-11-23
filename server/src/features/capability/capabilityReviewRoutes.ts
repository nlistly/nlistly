import express from "express";
import type { CapabilityReviewStore } from "../../db/capability/capabilityReviews.js";
import { inputObject, pathId } from "./capabilityInput.js";

export function capabilityReviewRoutes(
  store: CapabilityReviewStore,
  username: (req: express.Request) => string
) {
  const router = express.Router();
  router.get("/reviews/:id/eligible-reviewers", async (req, res, next) => {
    try {
      const query = inputObject(req.query, ["q"]);
      res.json(await store.eligibleReviewers(pathId(req.params.id), query.q, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.get("/awards/:id/revocation-context", async (req, res, next) => {
    try {
      const query = inputObject(req.query, ["version"]);
      res.json(
        await store.revocationContext(pathId(req.params.id), pathId(query.version), username(req))
      );
    } catch (error) {
      next(error);
    }
  });
  router.post("/reviews", async (req, res, next) => {
    try {
      res.status(201).json(await store.createReview(req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.get("/reviews", async (req, res, next) => {
    try {
      res.json(await store.listReviews(username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.get("/reviews/:id", async (req, res, next) => {
    try {
      res.json(await store.getReview(pathId(req.params.id), username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.put("/reviews/:id/self", async (req, res, next) => {
    try {
      res.json(await store.saveSelf(pathId(req.params.id), req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.post("/reviews/:id/self/submit", async (req, res, next) => {
    try {
      res.json(await store.submitSelf(pathId(req.params.id), req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.put("/reviews/:id/reviewer", async (req, res, next) => {
    try {
      res.json(await store.saveReviewer(pathId(req.params.id), req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.post("/reviews/:id/reassign", async (req, res, next) => {
    try {
      res.json(await store.reassignReview(pathId(req.params.id), req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.post("/reviews/:id/reviewer/submit", async (req, res, next) => {
    try {
      res.json(await store.submitReviewer(pathId(req.params.id), req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.put("/reviews/:id/approver", async (req, res, next) => {
    try {
      res.json(await store.saveApprover(pathId(req.params.id), req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.post("/reviews/:id/decision", async (req, res, next) => {
    try {
      res.json(await store.decideReview(pathId(req.params.id), req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.post("/awards/:id/revoke", async (req, res, next) => {
    try {
      res.json(await store.revokeAward(pathId(req.params.id), req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  router.post("/reviews/:id/withdraw", async (req, res, next) => {
    try {
      res.json(await store.withdrawReview(pathId(req.params.id), req.body, username(req)));
    } catch (error) {
      next(error);
    }
  });
  return router;
}
