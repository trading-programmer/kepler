// A proactive message asks only what an offer stands behind (brain/modules/proactiveCheck): a question with no offer
// would leave the owner's "yes" with nothing to do.
import { test } from "node:test";
import assert from "node:assert/strict";
import { withoutOfferQuestion } from "../../brain/modules/proactiveCheck/index.js";

test("a closing offer question becomes a statement, however it is joined", () => {
  assert.equal(withoutOfferQuestion("Build red in web-app, compile error in Program.cs, shall I analyse it?"), "Build red in web-app, compile error in Program.cs.");
  assert.equal(withoutOfferQuestion("Build red in web-app — should I rerun the jobs?"), "Build red in web-app.");
  assert.equal(withoutOfferQuestion("Mail from Sam Rivera about the release; want me to look?"), "Mail from Sam Rivera about the release.");
  assert.equal(withoutOfferQuestion("Build rot in web-app — soll ich die Jobs neu starten?"), "Build rot in web-app.", "every language's question");
  assert.equal(withoutOfferQuestion("Release 1.25 is out."), "Release 1.25 is out.");
  assert.equal(withoutOfferQuestion(null), null);
});
