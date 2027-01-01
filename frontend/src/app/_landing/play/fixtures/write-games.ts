import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { format } from "prettier";

import { recordGames } from "./record";

/**
 * Writes `games.json` again after a figure or a rule was changed on purpose. Raise `VERSION` in
 * `figures.ts` first, then, in `frontend/`: `npx tsx src/app/_landing/play/fixtures/write-games.ts`
 */
const file = fileURLToPath(new URL("./games.json", import.meta.url));
void format(JSON.stringify(recordGames()), { parser: "json" }).then((json) =>
  writeFileSync(file, json)
);
