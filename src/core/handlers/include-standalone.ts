/*
 * include-standalone.ts
 *
 * Copyright (C) 2023 Posit Software, PBC
 */

import { IncludeState, LanguageCellHandlerContext } from "./types.ts";

import {
  asMappedString,
  EitherString,
  mappedConcat,
  MappedString,
  mappedString,
} from "../lib/mapped-text.ts";

import { rangedLines } from "../lib/ranged-text.ts";
import { isBlockShortcode } from "../lib/parse-shortcode.ts";
import { dirname, relative, resolve } from "../../deno_ral/path.ts";
import { pathWithForwardSlashes, safeExistsSync } from "../path.ts";
import { codeFenceTracker, includePathFixer } from "./include-paths.ts";

export const standaloneInclude = async (
  handlerContext: LanguageCellHandlerContext,
  filename: string,
  inCode = false, // whether the include is inside a code block
): Promise<MappedString> => {
  const source = handlerContext.options.context.target.source;
  const project = handlerContext.options.context.project;
  const retrievedFiles: string[] = [source];

  const textFragments: EitherString[] = [];
  if (!handlerContext.options.state) {
    handlerContext.options.state = {};
  }
  if (!handlerContext.options.state.include) {
    handlerContext.options.state.include = {
      includes: [],
    };
  }
  const includeState = handlerContext.options.state.include as IncludeState;

  // A nested include is relative to the main file, or failing that, to the
  // file that contains it
  const resolveNested = (filename: string, parent: string) => {
    const nested = resolve(dirname(parent), filename);
    return filename.startsWith("/") ||
        safeExistsSync(handlerContext.resolvePath(filename)) ||
        !safeExistsSync(nested)
      ? filename
      : pathWithForwardSlashes(relative(dirname(source), nested));
  };

  const retrieveInclude = async (filename: string, inCode: boolean) => {
    const path = handlerContext.resolvePath(filename);

    if (retrievedFiles.indexOf(path) !== -1) {
      throw new Error(
        `Include directive found circular include of file ${filename}.`,
      );
    }

    let includeSrc;
    try {
      includeSrc = asMappedString(
        Deno.readTextFileSync(path),
        path,
      );
    } catch (_e) {
      const errMsg: string[] = [`Include directive failed.`];
      errMsg.push(...retrievedFiles.map((s) => `  in file ${s}, `));
      errMsg.push(
        `  could not find file ${path
          //            relative(handlerContext.options.context.target.source, path)
        }.`,
      );
      throw new Error(errMsg.join("\n"));
    }

    retrievedFiles.push(path);

    const fixPaths = includePathFixer(
      source,
      path,
      project.isSingleFile ? undefined : project,
    );
    const isCode = codeFenceTracker();
    let rangeStart = 0;
    for (const { substring, range } of rangedLines(includeSrc.value)) {
      const lineInCode = isCode(substring) || inCode;
      const m = isBlockShortcode(substring);
      if (m && m.name.toLocaleLowerCase() === "include") {
        textFragments.push(
          mappedString(includeSrc, [{
            start: rangeStart,
            end: range.start,
          }]),
        );
        rangeStart = range.end;
        const params = m.params;
        if (params.length === 0) {
          throw new Error("Include directive needs file parameter");
        }

        const target = resolveNested(params[0], path);
        includeState.includes.push({ source: filename, target });
        await retrieveInclude(target, lineInCode);
      } else if (fixPaths && !lineInCode) {
        for (const { start, end, value } of fixPaths(substring)) {
          textFragments.push(
            mappedString(includeSrc, [
              { start: rangeStart, end: range.start + start },
              value,
            ]),
          );
          rangeStart = range.start + end;
        }
      }
    }
    if (rangeStart !== includeSrc.value.length) {
      textFragments.push(
        mappedString(includeSrc, [{
          start: rangeStart,
          end: includeSrc.value.length,
        }]),
      );
    }
    textFragments.push(includeSrc.value.endsWith("\n") ? "\n" : "\n\n");

    retrievedFiles.pop();
  };

  await retrieveInclude(filename, inCode);

  return Promise.resolve(mappedConcat(textFragments));
};
