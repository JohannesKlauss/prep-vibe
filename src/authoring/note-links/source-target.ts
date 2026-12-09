import * as v from "valibot";
import { blockAnchor, type BlockAnchor } from "../blocks/pfm-blocks";
import type { NotePath } from "../../workspace/campaign-workspace";

export type SourceTarget =
  | { kind: "note"; path: NotePath }
  | { kind: "block"; path: NotePath; anchor: BlockAnchor };

export function sourceTargetFromLink(path: NotePath, fragment: string): SourceTarget {
  try {
    const anchor = v.safeParse(blockAnchor, decodeURIComponent(fragment).toLowerCase());

    if (anchor.success) return { kind: "block", path, anchor: anchor.output };
  } catch {
    // Unknown or malformed fragments still open the recognized campaign note.
  }

  return { kind: "note", path };
}
