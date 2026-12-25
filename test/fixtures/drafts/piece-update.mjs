import { createHash } from "node:crypto";
import * as Y from "yjs";

let input = "";
for await (const chunk of process.stdin) input += chunk;
const { piece_id: pieceId, body } = JSON.parse(input);
const doc = new Y.Doc({ gc: false });
try {
  doc.getText(`piece:${pieceId}`).insert(0, body);
  const data = Y.encodeStateAsUpdate(doc);
  process.stdout.write(JSON.stringify({
    data: Buffer.from(data).toString("base64"),
    digest: createHash("sha256").update(data).digest("hex"),
    body_bytes: Buffer.byteLength(body),
  }));
} finally {
  doc.destroy();
}
