import * as fs from "fs";
import * as path from "path";
import { z } from "zod";
import { RawConfig, TargetConfig } from "./types";
import { VersionsFile } from "./provider-allowlist/files";

export const generateJSONSchema = (dir: string) => {
  const configJSONSchema = z.toJSONSchema(RawConfig, {
    io: "input", // https://github.com/colinhacks/zod/issues/5360
  });
  fs.writeFileSync(
    path.join(dir, "tfaction-root.json"),
    JSON.stringify(configJSONSchema, null, 2),
  );

  const targetConfigJSONSchema = z.toJSONSchema(TargetConfig, {
    io: "input", // https://github.com/colinhacks/zod/issues/5360
  });
  fs.writeFileSync(
    path.join(dir, "tfaction.json"),
    JSON.stringify(targetConfigJSONSchema, null, 2),
  );

  const versionsFileJSONSchema = z.toJSONSchema(VersionsFile, {
    io: "input", // https://github.com/colinhacks/zod/issues/5360
  });
  fs.writeFileSync(
    path.join(dir, "terraform-provider-versions.json"),
    JSON.stringify(versionsFileJSONSchema, null, 2),
  );
};
