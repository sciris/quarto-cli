/*
 * website-include-paths.test.ts
 *
 * Tests that relative paths in an included file still work when the file is in
 * a different directory from the page that includes it.
 *
 * Copyright (C) 2026 Posit Software, PBC
 */

import { docs } from "../../utils.ts";
import { join } from "../../../src/deno_ral/path.ts";
import { existsSync } from "../../../src/deno_ral/fs.ts";
import { testQuartoCmd } from "../../test.ts";
import {
  ensureFileRegexMatches,
  ensureHtmlElements,
  printsMessage,
} from "../../verify.ts";

const renderDir = docs("websites/include-paths/site");
const outDir = join(Deno.cwd(), renderDir, "_site");
const contribute = join(outDir, "sub", "index.html");
const parts = join(outDir, "sub", "parts.html");

testQuartoCmd(
  "render",
  [renderDir],
  [
    // A file outside the project: links into the project work in every syntax
    ensureFileRegexMatches(
      contribute,
      [
        /href="\.\.\/guide\/debug\.html#tips"[^>]*>inline</,
        /href="\.\.\/guide\/debug\.html"[^>]*>reference</,
        /href="\.\.\/guide\/debug\.html"[^>]*>html</,
        /href="\.\.\/guide\/debug\.html"[^>]*>list</,
        /href="#using-ai"[^>]*>anchor</,
        /href="https:\/\/example\.com\/site\/guide\/debug\.qmd"[^>]*>web</,
        // A file outside the project, included by another page
        /href="\.\.\/guide\/conduct\.html#conduct"[^>]*>alias</,
        // ...or by several
        /href="\.\.\/guide\/security_a\.html"[^>]*>ambiguous</,
        // Nothing in the project to link to, so it is left as it was
        /href="LICENSE\.md"[^>]*>unpublished</,
        /\[span\]\(site\/guide\/debug\.qmd\)/,
      ],
      [/\]\(\.\.\/guide\/debug\.qmd\)/], // Code is not changed
    ),
    // Warns once about the file included by several pages, but not about the
    // one included by a single page
    printsMessage({
      level: "WARN",
      regex:
        /SECURITY\.md is included by more than one page \(guide\/security_a\.qmd, guide\/security_b\.qmd\)/g,
      count: 1,
    }),
    printsMessage({ level: "WARN", regex: /CODE_OF_CONDUCT/, negate: true }),
    // Quarto's own warning about a link with no page is unchanged
    printsMessage({
      level: "WARN",
      regex: /Unable to resolve link target: sub\/LICENSE\.md/,
    }),
    // ...and the other way around
    ensureFileRegexMatches(
      join(outDir, "guide", "conduct.html"),
      [/href="\.\.\/sub\/index\.html#using-ai"[^>]*>back</],
    ),
    // A file in the project, in a callout, with a nested include
    ensureHtmlElements(parts, [
      ".callout img[src='../parts/images/dot.svg']",
      ".callout a[href='../sub/index.html']", // Exists for the page, so wins
      ".callout a[href='../guide/debug.html']",
    ]),
    ensureFileRegexMatches(parts, [/\(images\/dot\.svg\)/]),
  ],
  {
    teardown: async () => {
      if (existsSync(outDir)) {
        await Deno.remove(outDir, { recursive: true });
      }
    },
  },
);
