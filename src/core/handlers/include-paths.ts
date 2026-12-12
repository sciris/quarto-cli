/*
 * include-paths.ts
 *
 * Fixes relative paths in included files. An include pastes text into the
 * main document, so a relative path that is right for the included file is
 * wrong when the two are in different directories.
 *
 * A path that exists relative to the main document is left alone, so only
 * paths that would otherwise be broken are changed. The exception is a link to
 * a Markdown file that is not itself a page, but is included by one (e.g.
 * CODE_OF_CONDUCT.md, included by conduct.qmd): it becomes a link to the page.
 *
 * Copyright (C) 2026 Posit Software, PBC
 */

import {
  dirname,
  extname,
  isAbsolute,
  relative,
  resolve,
} from "../../deno_ral/path.ts";
import { warning } from "../../deno_ral/log.ts";
import { pathWithForwardSlashes, safeExistsSync } from "../path.ts";
import { isBlockShortcode } from "../lib/parse-shortcode.ts";
import { lines } from "../lib/text.ts";
import { ProjectContext } from "../../project/types.ts";

const kMarkdownExtensions = [".md", ".markdown", ".qmd", ".rmd"];

// Code spans are matched first, so that paths inside them are skipped. Then:
// inline links and images, link reference definitions (but not footnotes),
// and src/href attributes in HTML.
const kPathRegex =
  /(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)|(\]\(\s*|^ {0,3}\[[^\]^][^\]]*\]:\s*|\s(?:src|href)\s*=\s*["'])(<[^<>]+>|[^\s<>()"']+)/gi;

// Returns a function that is called with each line in turn, and says whether
// it is part of a fenced code block (including the fences themselves)
export function codeFenceTracker(): (line: string) => boolean {
  let fence: string | undefined;
  return (line: string) => {
    const m = line.trimEnd().match(
      /^[\s>]*(?:(?:[-*+]|\d+[.)])\s+)?(`{3,}|~{3,})(.*)$/,
    );
    if (fence === undefined) {
      if (m && !(m[1].startsWith("`") && m[2].includes("`"))) {
        fence = m[1];
        return true;
      }
      return false;
    }
    if (m && m[1].startsWith(fence) && m[2].trim() === "") {
      fence = undefined;
    }
    return true;
  };
}

export interface PathReplacement {
  start: number;
  end: number;
  value: string;
}

const isMarkdown = (file: string) =>
  kMarkdownExtensions.includes(extname(file).toLowerCase());

// For each project, the pages that include each file
const includingPages = new WeakMap<string[], Map<string, string[]>>();

// Finds the page that shows the contents of a Markdown file, if the file isn't
// a page itself. If several pages include it, warns and uses the first.
export function pageIncluding(
  project: Pick<ProjectContext, "dir" | "files">,
  file: string,
): string | undefined {
  const inputs = project.files.input;
  if (!isMarkdown(file) || inputs.includes(file)) {
    return undefined;
  }
  let pages = includingPages.get(inputs);
  if (!pages) {
    pages = new Map();
    for (const input of inputs.filter(isMarkdown)) {
      for (const target of includedFiles(input, project.dir)) {
        pages.set(target, [...(pages.get(target) ?? []), input]);
      }
    }
    includingPages.set(inputs, pages);
  }
  const including = pages.get(file);
  if (including && including.length > 1) {
    const name = (path: string) =>
      pathWithForwardSlashes(relative(project.dir, path));
    including.sort();
    warning(
      `${name(file)} is included by more than one page (${
        including.map(name).join(", ")
      }), so links to it are ambiguous. Using ${name(including[0])}.`,
    );
    including.splice(1); // Only warn once
  }
  return including?.[0];
}

function includedFiles(input: string, projectDir: string): Set<string> {
  const files = new Set<string>();
  const text = safeExistsSync(input) ? Deno.readTextFileSync(input) : "";
  if (text.includes("{{< include ")) {
    const isCode = codeFenceTracker();
    for (const line of lines(text)) {
      const shortcode = !isCode(line) && isBlockShortcode(line, true);
      const path = shortcode && shortcode.name === "include" &&
        shortcode.params[0];
      if (path) {
        files.add(
          path.startsWith("/")
            ? resolve(projectDir, `.${path}`)
            : resolve(dirname(input), path),
        );
      }
    }
  }
  return files;
}

// Returns a function that finds the paths to replace in a line of an included
// file, or undefined if the file isn't Markdown
export function includePathFixer(
  mainFile: string,
  includedFile: string,
  project?: Pick<ProjectContext, "dir" | "files">, // undefined if a single file
): ((line: string) => PathReplacement[]) | undefined {
  const mainDir = dirname(mainFile);
  const includedDir = dirname(includedFile);
  if (
    !isMarkdown(includedFile) ||
    isAbsolute(relative(mainDir, includedDir)) // on another drive
  ) {
    return undefined;
  }

  const fixPath = (path: string): string | undefined => {
    const bracketed = path.startsWith("<");
    const ref = bracketed ? path.slice(1, -1) : path;
    const [, file, suffix] = ref.match(/^([^#?]*)(.*)$/)!;
    if (
      file === "" || /^[/\\]/.test(file) || /^[a-z][a-z0-9+.-]*:/i.test(file)
    ) {
      return undefined; // an anchor, or already absolute
    }

    let decoded = file;
    try {
      decoded = decodeURIComponent(file);
    } catch {
      // not URL-encoded, so use it as it is
    }
    const fromMain = resolve(mainDir, decoded);
    const inMain = safeExistsSync(fromMain);
    const target = inMain ? fromMain : resolve(includedDir, decoded);
    if (!safeExistsSync(target)) {
      return undefined;
    }
    const page = project && pageIncluding(project, target);
    if (!page && (inMain || (project && !isWithin(project.dir, target)))) {
      return undefined; // already right, or not in the project
    }

    let fixed = pathWithForwardSlashes(relative(mainDir, page ?? target)) ||
      ".";
    if (/[/\\]$/.test(file)) {
      fixed += "/";
    }
    if (!bracketed && /[%\s]/.test(file + fixed)) {
      fixed = encodeURI(fixed);
    }
    fixed += suffix;
    return bracketed ? `<${fixed}>` : fixed;
  };

  return (line: string) => {
    const replacements: PathReplacement[] = [];
    for (const m of line.matchAll(kPathRegex)) {
      const path = m[3];
      const value = path && fixPath(path);
      if (value) {
        const end = m.index + m[0].length;
        replacements.push({ start: end - path.length, end, value });
      }
    }
    return replacements;
  };
}

function isWithin(dir: string, path: string) {
  const rel = relative(dir, path);
  return rel !== ".." && !/^\.\.[/\\]/.test(rel) && !isAbsolute(rel);
}
