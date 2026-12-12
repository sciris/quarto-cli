/*
 * include-paths.test.ts
 *
 * Copyright (C) 2026 Posit Software, PBC
 */
import { assert, assertEquals } from "testing/asserts";
import { dirname, join } from "../../src/deno_ral/path.ts";
import {
  codeFenceTracker,
  includePathFixer,
  pageIncluding,
} from "../../src/core/handlers/include-paths.ts";
import { unitTest } from "../test.ts";

type Project = { dir: string; files: { input: string[] } };

// deno-lint-ignore require-await
unitTest("include-paths - fix paths", async () => {
  const root = Deno.makeTempDirSync();
  try {
    for (
      const file of [
        "docs/page/index.qmd",
        "docs/page/both.md",
        "docs/guide/a.qmd",
        "docs/guide/a b.qmd",
        "docs/guide/é.qmd",
        "both.md",
        "outside.md",
      ]
    ) {
      Deno.mkdirSync(dirname(join(root, file)), { recursive: true });
      Deno.writeTextFileSync(join(root, file), "");
    }

    const main = join(root, "docs/page/index.qmd");
    const fix = (line: string, project?: Project) => {
      const fixer = includePathFixer(main, join(root, "README.md"), project)!;
      for (const { start, end, value } of fixer(line).reverse()) {
        line = line.slice(0, start) + value + line.slice(end);
      }
      return line;
    };

    const changed = [
      ["[x](docs/guide/a.qmd)", "[x](../guide/a.qmd)"],
      ["[x](./docs/guide/a.qmd)", "[x](../guide/a.qmd)"],
      ["[x](docs/guide/a.qmd?b#c)", "[x](../guide/a.qmd?b#c)"],
      ["[x](docs/guide/)", "[x](../guide/)"],
      ['![x](docs/guide/a.qmd "t"){.c}', '![x](../guide/a.qmd "t"){.c}'],
      ["[x](<docs/guide/a b.qmd>)", "[x](<../guide/a b.qmd>)"],
      ["[x](docs/guide/a%20b.qmd)", "[x](../guide/a%20b.qmd)"],
      ["[x](docs/guide/é.qmd)", "[x](../guide/é.qmd)"],
      ["[`x`](docs/guide/a.qmd)", "[`x`](../guide/a.qmd)"],
      ["[x]: docs/guide/a.qmd", "[x]: ../guide/a.qmd"],
      ["<img src='docs/guide/a.qmd'>", "<img src='../guide/a.qmd'>"],
      [
        "[![x](docs/guide/a.qmd)](docs/guide/a.qmd) `[x](docs/guide/a.qmd)`",
        "[![x](../guide/a.qmd)](../guide/a.qmd) `[x](docs/guide/a.qmd)`",
      ],
      ["[x](outside.md)", "[x](../../outside.md)"],
    ];
    for (const [before, after] of changed) {
      assertEquals(fix(before), after);
    }

    const unchanged = [
      "[x](both.md)", // Exists relative to the main file
      "[x](missing.md)",
      "[x](#a)",
      "[x](/docs/guide/a.qmd)",
      "[x](https://example.com/docs/guide/a.qmd)",
      "[^x]: docs/guide/a.qmd",
      "docs/guide/a.qmd (docs/guide/a.qmd)",
    ];
    for (const line of unchanged) {
      assertEquals(fix(line), line);
    }

    // Targets outside the project are left alone
    const project = { dir: join(root, "docs"), files: { input: [main] } };
    assertEquals(fix("[x](outside.md)", project), "[x](outside.md)");
    assertEquals(
      fix("[x](docs/guide/a.qmd)", project),
      "[x](../guide/a.qmd)",
    );

    // Only Markdown is changed
    assert(!includePathFixer(main, join(root, "script.py")));

    // A file that is included by one page is an alias for the page
    const page = (name: string, text: string) => {
      const file = join(root, "docs", name);
      Deno.writeTextFileSync(file, text);
      return file;
    };
    const conduct = page("conduct.qmd", "{{< include ../outside.md >}}\n");
    const site = { dir: join(root, "docs"), files: { input: [main, conduct] } };
    assertEquals(fix("[x](outside.md#a)", site), "[x](../conduct.qmd#a)");
    assertEquals(
      fix("[x](../../outside.md)", site), // Found from the main file
      "[x](../conduct.qmd)",
    );
    assertEquals(fix("[x](both.md)", site), "[x](both.md)");

    const outside = join(root, "outside.md");
    const including = (...input: string[]) =>
      pageIncluding({ dir: join(root, "docs"), files: { input } }, outside);
    const second = page("second.qmd", "{{< include /../outside.md >}}\n");
    const code = page("code.qmd", "```\n{{< include ../outside.md >}}\n```\n");
    assertEquals(including(second, code), second);
    assertEquals(including(second, conduct), conduct); // Ambiguous: first
    assertEquals(including(conduct, outside), undefined); // Already a page
  } finally {
    Deno.removeSync(root, { recursive: true });
  }
});

// deno-lint-ignore require-await
unitTest("include-paths - code fences", async () => {
  const code = (text: string) => {
    const isCode = codeFenceTracker();
    return text.split("\n").map((line) => isCode(line) ? "x" : ".").join("");
  };
  assertEquals(code("a\n```r\na\n```\na"), ".xxx.");
  assertEquals(code("````\n```\na\n````\na"), "xxxx."); // Shorter inner fence
  assertEquals(code("~~~\n```\n~~~\na"), "xxx.");
  assertEquals(code("```a``` b\na"), ".."); // A code span, not a fence
  assertEquals(code("- ```\n  a\n  ```\n- a"), "xxx.");
});
