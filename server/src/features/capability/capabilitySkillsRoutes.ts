import express from "express";
import {
  capabilitySkillInputs,
  type CapabilitySkillsStore,
} from "../../db/capability/capabilitySkills.js";
import { inputObject, pathId } from "./capabilityInput.js";

export const capabilitySkillsNoStore: express.RequestHandler = (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
};

export function capabilitySkillsRoutes(
  store: CapabilitySkillsStore,
  username: (req: express.Request) => string
) {
  const router = express.Router();
  router.use("/skills", capabilitySkillsNoStore);
  router.get("/skills/catalogue", async (req, res) => {
    inputObject(req.query, []);
    res.json(await store.catalogue(username(req)));
  });
  router.get("/skills/people", async (req, res) => {
    inputObject(req.query, []);
    res.json(await store.people(username(req)));
  });
  router.get("/skills/profiles/:employeeId", async (req, res) => {
    inputObject(req.query, []);
    res.json(await store.profile(pathId(req.params.employeeId), username(req)));
  });
  router.put("/skills/me/items/:itemId", async (req, res) => {
    inputObject(req.query, []);
    const body = capabilitySkillInputs.entry(req.body);
    res.json(await store.addItem(pathId(req.params.itemId), body, username(req)));
  });
  router.delete("/skills/me/entries/:entryId", async (req, res) => {
    inputObject(req.query, []);
    if (req.body !== undefined) inputObject(req.body, []);
    res.json(await store.removeEntry(pathId(req.params.entryId), username(req)));
  });

  router.get("/skills/requests", async (req, res) => {
    inputObject(req.query, []);
    res.json(await store.requests(username(req)));
  });
  router.post("/skills/requests", async (req, res) => {
    inputObject(req.query, []);
    res
      .status(201)
      .json(await store.requestItem(capabilitySkillInputs.request(req.body), username(req)));
  });
  router.get("/skills/admin", async (req, res) => {
    inputObject(req.query, []);
    res.json(await store.administration(username(req)));
  });
  router.post("/skills/admin/categories", async (req, res) => {
    inputObject(req.query, []);
    res
      .status(201)
      .json(await store.createCategory(capabilitySkillInputs.category(req.body), username(req)));
  });
  router.put("/skills/admin/categories/:id", async (req, res) => {
    inputObject(req.query, []);
    res.json(
      await store.updateCategory(
        pathId(req.params.id),
        capabilitySkillInputs.category(req.body, true),
        username(req)
      )
    );
  });
  router.post("/skills/admin/items", async (req, res) => {
    inputObject(req.query, []);
    res
      .status(201)
      .json(await store.createItem(capabilitySkillInputs.item(req.body), username(req)));
  });
  router.put("/skills/admin/items/:id", async (req, res) => {
    inputObject(req.query, []);
    res.json(
      await store.updateItem(
        pathId(req.params.id),
        capabilitySkillInputs.item(req.body, true),
        username(req)
      )
    );
  });
  router.post("/skills/admin/requests/:id/decision", async (req, res) => {
    inputObject(req.query, []);
    res.json(
      await store.decideRequest(
        pathId(req.params.id),
        capabilitySkillInputs.decision(req.body),
        username(req)
      )
    );
  });
  return router;
}
