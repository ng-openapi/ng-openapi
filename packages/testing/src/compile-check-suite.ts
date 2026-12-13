import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, it } from "vitest";
import { generateFromConfig, GeneratorConfig } from "ng-openapi";
import { collidingNames } from "@ng-openapi/shared";
import { expectGeneratedCodeCompiles } from "./compile-generated";
import { expectModelReferencesBound } from "./model-bindings";

const SPEC_SOURCES = [
    { label: "OpenAPI 2.0", envVar: "OPENAPI_SPEC_V2_URL" },
    { label: "OpenAPI 3.0", envVar: "OPENAPI_SPEC_V3_URL" },
    { label: "OpenAPI 3.1", envVar: "OPENAPI_SPEC_V3_1_URL" },
    { label: "OpenAPI 3.2", envVar: "OPENAPI_SPEC_V3_2_URL" },
] as const;

type ConfigBuilder = (input: string, output: string) => GeneratorConfig;

export function registerCompileCheckSuite(suiteName: string, buildConfig: ConfigBuilder): void {
    describe(suiteName, () => {
        const tempDirs: string[] = [];
        // Must live outside node_modules: the generator adds imports via the
        // TypeScript language service, which refuses to auto-import from files
        // it considers external libraries — anything under a node_modules dir.
        const tmpRoot = join(process.cwd(), "tmp", "ng-openapi-tests");
        mkdirSync(tmpRoot, { recursive: true });

        afterAll(() => {
            for (const dir of tempDirs) {
                try {
                    rmSync(dir, { recursive: true, force: true });
                } catch {
                    // best-effort cleanup
                }
            }
        });

        for (const { label, envVar } of SPEC_SOURCES) {
            const specUrl = process.env[envVar];

            it.skipIf(!specUrl)(
                `generates compilable code from ${label} spec`,
                async () => {
                    const outputDir = mkdtempSync(join(tmpRoot, "out-"));
                    tempDirs.push(outputDir);

                    const { warnings } = await generateFromConfig(buildConfig(specUrl as string, outputDir));

                    expectGeneratedCodeCompiles(outputDir, `${label} code`);
                    // Compiling does not show that a model is bound to the right
                    // thing: one named like a global compiles against the global.
                    // A name the run warned about is bound elsewhere on purpose.
                    expectModelReferencesBound(outputDir, { except: collidingNames(warnings) });
                },
                120_000,
            );
        }
    });
}
