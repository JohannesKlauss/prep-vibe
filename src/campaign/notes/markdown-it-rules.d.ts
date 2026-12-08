declare module "markdown-it/lib/rules_inline/link.mjs" {
  export default function link(
    state: import("markdown-it/lib/rules_inline/state_inline.mjs").default,
    silent: boolean,
  ): boolean;
}

declare module "markdown-it/lib/rules_block/reference.mjs" {
  export default function reference(
    state: import("markdown-it/lib/rules_block/state_block.mjs").default,
    startLine: number,
    endLine: number,
    silent: boolean,
  ): boolean;
}

declare module "markdown-it/lib/rules_inline/image.mjs" {
  export default function image(
    state: import("markdown-it/lib/rules_inline/state_inline.mjs").default,
    silent: boolean,
  ): boolean;
}
