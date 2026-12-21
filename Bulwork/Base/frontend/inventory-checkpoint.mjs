import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

export async function readInventoryCheckpoint(path) {
  try {
    return {
      status: "LOADED",
      checkpoint: JSON.parse(await readFile(path, "utf8"))
    };
  } catch (error) {
    if (error?.code === "ENOENT") return { status: "MISSING", checkpoint: null };
    if (error instanceof SyntaxError) return { status: "CORRUPT", checkpoint: null };
    throw error;
  }
}

export async function writeInventoryCheckpoint(path, checkpoint) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(checkpoint, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}
