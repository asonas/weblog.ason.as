import { buildAgentCreate, buildAgentEdit } from "./agentEdit.js";
import { migrateArticle } from "./migrateArticle.js";
import { reconstructStoredDraft } from "./storedInput.js";

// Local process transport only; production invocation requires an authenticated internal path.
let input = "";
for await (const chunk of process.stdin) input += chunk;
const job = JSON.parse(input);
process.stdout.write(
  JSON.stringify(
    job.operation === "agent_create"
      ? buildAgentCreate(job.body, job.tags)
      : job.operation === "agent_edit"
        ? buildAgentEdit(reconstructStoredDraft(job), job.request)
        : job.operation === "migration"
          ? (() => {
              const result = reconstructStoredDraft(job);
              return migrateArticle(result.data, result.through, job.diary);
            })()
          : reconstructStoredDraft(job),
  ),
);
