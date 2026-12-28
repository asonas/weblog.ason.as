import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import * as Y from "yjs";
import { DraftSession } from "./draftSession";

test("session records only newly received agent update sequences", async () => {
  const session: DraftSession = Reflect.construct(DraftSession, [
    "draft",
    async () => "csrf",
  ]);
  const remote = new Y.Doc();
  remote.getText("body").insert(0, "remote body");
  const data = Y.encodeStateAsUpdate(remote);
  const digest = createHash("sha256").update(data).digest("hex");
  const internal = session as unknown as {
    catchUp(): Promise<void>;
    request: () => Promise<unknown>;
    persist: () => Promise<void>;
    snapshot: () => { agentUpdate?: number };
  };
  internal.persist = async () => {};
  let sequence = 0;
  const receive = async (updateId?: string) => {
    sequence++;
    internal.request = async () => ({
      protocol: 1,
      generation: 1,
      through: sequence,
      cursor: sequence,
      metadata: {},
      updates: [
        {
          sequence,
          update_id: updateId,
          data: Buffer.from(data).toString("base64"),
          digest,
        },
      ],
    });
    await internal.catchUp();
  };
  await receive("author-update");
  assert.equal(session.agentUpdate, undefined);
  await receive();
  assert.equal(session.agentUpdate, undefined);
  await receive("agent-first");
  assert.equal(session.agentUpdate, 3);
  await receive("author-next");
  assert.equal(session.agentUpdate, 3);
  await receive("agent-next");
  assert.equal(session.agentUpdate, 5);
  assert.equal(internal.snapshot().agentUpdate, undefined);
  assert.equal(session.body.toString(), "remote body");
  session.doc.destroy();
  remote.destroy();
});
