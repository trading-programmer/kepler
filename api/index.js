import express from "express";
import createChatRouter from "./chat.js";
import createSystemRouter from "./system.js";
import createBrainRouter from "./brain.js";
import createMemoryRouter from "./memory.js";
import createKnowledgeRouter from "./knowledge.js";
import createCockpitRouter from "./cockpit.js";
import createDeckRouter from "./deck.js";
import createSessionsRouter from "./sessions.js";
import createAtlasRouter from "./atlas.js";
import createResearchRouter from "./research.js";
import createBacklogRouter from "./backlog.js";
import createOrbitRouter from "./orbit.js";
import createSettingsRouter from "./settings.js";
import createGitRouter from "./git.js";
import createMobileRouter from "./mobile.js";
import createPluginsRouter from "./plugins.js";
import createIntroductionRouter from "./introduction.js";
import createOpenAICostsRouter from "./openaiCosts.js";
import createMascotRouter from "./mascot.js";
import createKeplersRouter from "./keplers.js";
import createOneRouter from "./one.js";

// Kepler's own routes under /api. A plugin's are mounted by app.js (core/pluginContext.js router() / apiRouter()).
export default function createApiRouter({ cfg, startedAt, port }) {
  const router = express.Router();

  router.use(createChatRouter({ cfg }));
  router.use(createIntroductionRouter());
  router.use(createSettingsRouter());
  router.use(createPluginsRouter());
  router.use(createGitRouter());
  router.use(createBrainRouter());
  router.use(createMemoryRouter());
  router.use(createKnowledgeRouter());
  router.use(createCockpitRouter());
  router.use(createDeckRouter());
  router.use(createMobileRouter());
  router.use(createOpenAICostsRouter());
  router.use(createMascotRouter());
  router.use(createKeplersRouter());
  router.use(createOneRouter());
  router.use(createSessionsRouter());
  router.use(createAtlasRouter());
  router.use(createResearchRouter());
  router.use(createBacklogRouter());
  router.use(createOrbitRouter({ base: `http://127.0.0.1:${port}` }));
  router.use(createSystemRouter({ startedAt }));

  return router;
}
